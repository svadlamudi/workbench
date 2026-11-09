'use strict';
// today.js: the Dashboard's Today page, in the host the board gives it (CB.dash.todayHost(), #dashToday):
// the day line (the day, then the agents, the dev env's lock and GitHub as chips, and the settings gear),
// the overseer's band (the day's briefing followed as a plan through what needs you now: the next step
// with its primary, then two more; briefed on the first visit of a day; the questions it takes) and six
// question cards, each a picture first: Who's waiting on me? (a bar per wait ending now, whose count with
// the turns and the PR steps is the Today tab's badge on every poll), What can I wrap up? (your PRs on a
// ladder of steps to merge), What's on my list today? (typed tasks tidied by an agent, deadlines,
// resources, edits by retyping, delete with Undo, Work on this), What's getting old? (open work by age),
// What did I do yesterday? (with Copy standup and Copy detailed) and How am I doing? (the day, week or
// month against the one before). A card's detail opens in the sheet over the right of the page: the
// actions waiting on you, the PR inbox by ticket, the whole list, the tickets in progress, the standup
// and the recorded activity, and every stat. It reads the board's poll (CB.dash.data(), cb:dashboard)
// and, only while it shows, GET /api/today, /api/today/tasks, /api/today/history and the briefing
// (CB.agent.briefing); GET /api/inbox too, which it reads every INBOX_HIDDEN_EVERY while the Dashboard
// shows the Board, for the badge, while GitHub is on. What the user's profile names (wbprofile: the
// lanes, the dev env) it reads as it draws. The board's flows run through their data-act names, its own
// controls through data-td, and a row's ⋯ menu through the row's own controls. Pure helpers live in
// todayutil.js. CB.today is the API. The gear on the day line opens Today settings, a dialog of the
// page's switches and the time its days start at (day_start, POST /api/today/settings).

(() => {
  const VIEW = 'today';
  const TODAY_EVERY = 60000;     // ms between reads of the day digest while Today shows
  const TASKS_EVERY = 60000;     // … of today's list
  const INBOX_EVERY = 60000;     // … of the PR inbox
  const INBOX_BUSY = 6000;       // … of the PR inbox while GitHub is being read for it
  const INBOX_HIDDEN_EVERY = 5 * 60000; // … of the PR inbox while the Dashboard shows the Board, as often as the server reads GitHub (inboxTTL)
  const HISTORY_EVERY = 10 * 60000;     // … of the history
  const HISTORY_BUSY = 30000;    // … of the history while GitHub's part of it is being read back
  const BRIEF_RUNNING = 5000;    // … of the briefing while it is written
  const BRIEF_IDLE = 60000;      // … of the briefing otherwise
  const SEEN_DELAY = 3000;       // ms after Today shows that the PRs shown count as seen
  const ROLLOVER_PAD = 2000;     // ms after the next day starts that Today reads it
  const UNDO_FOR = 8000;         // ms an Undo toast shows
  const TOAST_WHY = 120;         // characters of a failure's reason a toast quotes
  const FILE_MAX = 25 << 20;     // bytes of a file a task takes, as tasks.go does
  const CARD_TASKS = 4;          // the tasks What's on my list today? shows; its sheet has them all
  const CARD_MOVES = 2;          // the moves What can I wrap up? shows under its ladder
  const CARD_AGED = 4;           // the rows What's getting old? shows, the last saying how many more past them
  const TURN_KEYS = 4;           // the tickets the turns row of Who's waiting on me? names
  const CLOSE_LABEL = 18;        // characters of a ticket's label on a Close out chip
  const WORKED_LABEL = 26;       // characters of a no-ticket item's title on a Worked on chip
  const COLUMN_KEYS = 12;        // the keys a column of How am I doing? names in its tooltip
  const LOCK_LABEL_MIN = 0.12;   // the share of the lock's timeline a hold spans before its key shows inside it
  const LOCK_TICK = 2 * 3600000; // ms between the ticks of the lock's timeline, from the day's start
  const LOCK_TICK_LAST = 0.88;   // the share of the lock's timeline past which no tick is labelled, before now
  const DAY_MS = 864e5;
  const FOLDED = ['quiet', 'suggestions', 'dismissed']; // what today.collapsed holds before it was set
  const OPENABLE = ['gone-quiet'];  // the folds closed until opened, which today.opened lists
  const RECAP_TABS = [['standup', 'Standup'], ['activity', 'Activity']];
  const KEEP = { first: 'board.todayFirst', dayStart: 'today.dayStart', seen: 'today.seen', collapsed: 'today.collapsed', opened: 'today.opened', recapTab: 'today.recapTab',
    brief: 'today.brief', seeded: 'today.seeded', autoBrief: 'today.autoBrief', taskAgent: 'today.taskAgent', autoBriefed: 'today.autoBriefed', period: 'today.period', byLane: 'today.byLane' };
  // EMPTY_QUEUE stands in for the actions waiting on you (todayutil.actionQueue) until the board answers.
  const EMPTY_QUEUE = { groups: [], quiet: [], flightOnly: [], now: 0, flight: 0 };
  // CARDS are the question cards in their order, act now first: their id (data-q) and question.
  const CARDS = [['waiting', "Who's waiting on me?"], ['wrap', 'What can I wrap up?'], ['list', "What's on my list today?"],
    ['aging', "What's getting old?"], ['yesterday', 'What did I do yesterday?'], ['metrics', 'How am I doing?']];
  const QUESTION = Object.fromEntries(CARDS);
  const SMALL_LEADS = ['aging', 'yesterday']; // the cards of the second row lead at body size
  // How am I doing?'s periods (todayutil.PERIODS), the one shown until another is picked, and the
  // measures of its tiles.
  const PERIODS = [['day', 'Day'], ['week', 'Week'], ['month', 'Month']];
  const PERIOD = 'week';
  const MEASURES = [['shipped', 'Shipped'], ['merged', 'PRs merged'], ['reviews', 'Reviews given']];
  // PERIOD_WORDS say a period: its footer, what its tiles are against, and its column of the table.
  const PERIOD_WORDS = { day: ['Today so far against yesterday', 'yesterday', 'By day', 'Day'], week: ['The last 7 days against the 7 before', 'the 7 days before', 'By week', 'Week'],
    month: ['The last 30 days against the 30 before', 'the 30 days before', 'By month', 'Days'] };
  // AGING is the geometry of What's getting old?'s chart: its height, the y of its top (AGING.days)
  // and of 0 days (px); the x of its first lane, its last lane's end, Parked and the rule before it (%
  // of the width); the days of its grid and its y labels; a dot's radius, its hit circle's and how far
  // a dot steps aside from one it would cover; a label's gap from its dot, width a character and
  // height (px); the y of the lanes' names, and of the staggered ones in a narrow card.
  const AGING = { height: 128, top: 10, base: 98, days: 20, left: 7, right: 84, parked: 92.5, sep: 85.5, grid: [10, 15, 20], ticks: [0, 10, 20],
    dot: 4.5, hit: 10, step: 9, gap: 10, char: 6.2, line: 12, names: 113, stagger: 125 };
  // AGE_DOT is the mark of an item of What's getting old? by whom it waits on (todayutil.agingView).
  const AGE_DOT = { you: 'a-you', agent: 'a-agent', ci: 'a-rev', reviewers: 'a-rev', nobody: 'a-none', parked: 'a-park', todo: 'a-none' };
  const WAITS_ON = { you: 'you', agent: 'its agent', ci: 'CI', reviewers: 'reviewers', nobody: 'nobody' };
  // What became of asking the task agent to tidy a task: it answered (and its answer applies), the
  // task changed meanwhile (or taking the answer failed), or it gave no answer to take.
  const TIDY = { answered: 'answered', skipped: 'skipped', failed: 'failed' };
  const MAC = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || '');
  const UNDO_KEY = MAC ? '⌘Z' : 'Ctrl+Z';
  const u = todayutil;
  const P = wbprofile;
  // envName is the dev env's name, which every word of its lock says; '' without one.
  const envName = () => (P.get().devEnv || {}).name || '';
  // markTip explains an action's tier mark (MARK) by its kind.
  // githubOff says why the PR inbox is not read: GitHub is off, or needs the terminals, off here.
  const githubOff = () => (P.feature('github') ? 'GitHub needs the terminals, which are off here' : 'GitHub is off: put gh on the login PATH');
  const markTip = kind => (kind === 'devenv' ? `The ${envName()} lock waits on you` : MARK_TIP[kind] || '');

  const svg = (body, size = 14) => `<svg viewBox="0 0 16 16" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
  const ICON = {
    play: svg('<path d="M5 3.3v9.4l7.3-4.7z"/>'),
    edit: svg('<path d="M3 13l.7-2.8 6.8-6.8 2.1 2.1-6.8 6.8zM9.2 4.6l2.1 2.1"/>'),
    trash: svg('<path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.6 4.5l.6 8.5h5.6l.6-8.5M6.9 7v3.8M9.1 7v3.8"/>'),
    more: svg('<circle cx="3.5" cy="8" r="1" fill="currentColor"/><circle cx="8" cy="8" r="1" fill="currentColor"/><circle cx="12.5" cy="8" r="1" fill="currentColor"/>'),
    clip: svg('<path d="M10.6 5.3L6.4 9.5a1.2 1.2 0 001.7 1.7l4.6-4.6a2.4 2.4 0 00-3.4-3.4L4.6 7.9a3.6 3.6 0 005.1 5.1l3.3-3.3"/>', 13),
    calendar: svg('<rect x="2.5" y="3.5" width="11" height="10" rx="1.5"/><path d="M2.5 6.5h11M5.5 2v3M10.5 2v3"/>', 13),
    refresh: svg('<path d="M13 8a5 5 0 11-1.5-3.6M13 2.5v3h-3"/>', 12),
    gear: svg('<path d="M6.8 3.1L7 1.5H9L9.2 3.1A5 5 0 0 1 10.6 3.7L11.9 2.7 13.3 4.1 12.3 5.4A5 5 0 0 1 12.9 6.8L14.5 7V9L12.9 9.2A5 5 0 0 1 12.3 10.6L13.3 11.9 11.9 13.3 10.6 12.3A5 5 0 0 1 9.2 12.9L9 14.5H7L6.8 12.9A5 5 0 0 1 5.4 12.3L4.1 13.3 2.7 11.9 3.7 10.6A5 5 0 0 1 3.1 9.2L1.5 9V7L3.1 6.8A5 5 0 0 1 3.7 5.4L2.7 4.1 4.1 2.7 5.4 3.7A5 5 0 0 1 6.8 3.1z"/><circle cx="8" cy="8" r="2"/>'),
    open: svg('<path d="M9.5 2.5h4v4M13.5 2.5L8 8M11.5 9.5v4h-9v-9h4"/>', 12),
    chev: svg('<path d="M6 4l4 4-4 4"/>', 12),
    caret: svg('<path d="M4 6l4 4 4-4"/>', 12),
    x: svg('<path d="M4 4l8 8M12 4l-8 8"/>', 12),
    link: svg('<path d="M6.6 9.4a2.6 2.6 0 003.7 0l2.4-2.4a2.6 2.6 0 00-3.7-3.7l-.9.9M9.4 6.6a2.6 2.6 0 00-3.7 0L3.3 9a2.6 2.6 0 003.7 3.7l.9-.9"/>', 13),
    note: svg('<path d="M4 1.8h5.3l2.9 2.9v9.5H4zM9.2 2v2.9h2.9M6 8.2h4M6 10.8h4"/>', 13),
    file: svg('<path d="M4 1.5h5l3 3v10H4zM9 1.5v3h3"/>', 13),
    send: svg('<path d="M8 13V3.5M3.8 7.5L8 3.3l4.2 4.2"/>'),
    spark: '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M7 1.8l1.25 3.45L11.7 6.5 8.25 7.75 7 11.2 5.75 7.75 2.3 6.5l3.45-1.25z" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/><path d="M12.2 10.2l.55 1.45 1.45.55-1.45.55-.55 1.45-.55-1.45-1.45-.55 1.45-.55z" fill="currentColor"/></svg>',
    handoff: svg('<path d="M8 2.5l5.5 10h-11z"/>', 12),
    blocked: svg('<path d="M5.5 1.8h5l3.7 3.7v5l-3.7 3.7h-5l-3.7-3.7v-5z"/><path d="M5.2 8h5.6"/>', 12),
    stuck: svg('<circle cx="8" cy="8" r="6"/><path d="M8 4.8V8.6M8 11v.1"/>', 12),
    prSpace: svg('<circle cx="4.5" cy="3.5" r="1.5"/><circle cx="4.5" cy="12.5" r="1.5"/><circle cx="11.5" cy="12.5" r="1.5"/><path d="M4.5 5v6M11.5 11V6.5a2 2 0 00-2-2H7.5M9 3l-1.5 1.5L9 6"/>', 13),
    bubble: svg('<path d="M3 3.5h10v7H7.5L4.5 13v-2.5H3z"/>', 12),
    pr: svg('<circle cx="4.5" cy="3.5" r="1.5"/><circle cx="4.5" cy="12.5" r="1.5"/><circle cx="11.5" cy="12.5" r="1.5"/><path d="M4.5 5v6M11.5 11V6.5a2 2 0 00-2-2H7"/>', 12),
    merge: svg('<circle cx="4.5" cy="3.5" r="1.5"/><circle cx="4.5" cy="12.5" r="1.5"/><circle cx="11.5" cy="8" r="1.5"/><path d="M4.5 5v6M4.5 5c0 2.5 2 3 5.5 3"/>', 12),
    check: svg('<path d="M3.5 8.5l3 3 6-7"/>', 12),
    lock: svg('<rect x="3.5" y="7" width="9" height="6.5" rx="1.5"/><path d="M5.5 7V5a2.5 2.5 0 015 0v2"/>', 13),
    lockOpen: svg('<rect x="3.5" y="7" width="9" height="6.5" rx="1.5"/><path d="M5.5 7V5a2.5 2.5 0 014.8-1"/>', 13),
    copy: svg('<rect x="5.5" y="5.5" width="8" height="8" rx="1.5"/><path d="M10.5 5.5V3.5a1 1 0 00-1-1h-6a1 1 0 00-1 1v6a1 1 0 001 1h2"/>', 12),
    eye: svg('<path d="M1.8 8s2.3-4.2 6.2-4.2S14.2 8 14.2 8s-2.3 4.2-6.2 4.2S1.8 8 1.8 8z"/><circle cx="8" cy="8" r="1.8"/>', 12),
    flight: svg('<path d="M13 8a5 5 0 11-1.5-3.6M13 2.5v3h-3"/>', 11),
  };
  const RESOURCE_ICON = { link: ICON.link, note: ICON.note, file: ICON.file };
  const byKinds = (...entries) => Object.fromEntries(entries.flatMap(([kinds, v]) => kinds.map(k => [k, v])));
  const dot = state => `<span class="cb-dot" data-state="${state}"></span>`;
  // MARK is the tier mark of an action waiting on you by its kind, which markTip explains: the dev
  // env's lock its holder sits on, an agent blocked on you, a turn ended, a hand-off, a stuck round,
  // the ticket check, a person waiting on you, upkeep of your PR, a merge.
  const MARK = byKinds([['devenv'], ICON.lock], [['waiting', 'gate'], dot('waiting')], [['turn'], dot('turn')], [['handoff'], ICON.handoff], [['round-error'], ICON.stuck], [['blocked'], ICON.blocked],
    [['answer', 'changes', 'comment', 'review', 'rereview'], ICON.bubble], [['ci', 'conflict', 'rebase', 'reapprove'], ICON.pr], [['merge'], ICON.check]);
  const MARK_TIP = byKinds([['waiting', 'gate'], 'An agent waits on you'], [['turn'], 'Its turn ended'], [['handoff'], 'Hand-off ready'],
    [['round-error'], 'A review round is stuck'], [['blocked'], 'The ticket check blocked it'], [['answer', 'changes', 'comment', 'review', 'rereview'], 'Someone waits on you'],
    [['ci', 'conflict', 'rebase', 'reapprove'], 'Upkeep on your PR'], [['merge'], 'Ready to merge']);
  // STEP_ICON marks a step between one of your PRs and its merge on its chip: its CI failing, its base
  // ahead of it, comments to answer, an approval to get.
  const STEP_ICON = { ci: `<span class="tq-st-ci" title="checks failing">${ICON.x}</span>`, rebase: '<span title="behind its base">↓</span>',
    reply: `<span title="comments to answer">${ICON.bubble}</span>`, approval: '<span title="needs an approval">◌</span>' };
  // WHO_CHIP is who moves a ticket in progress that no agent of its works on: the chip's mark, words
  // and tooltip (CI's names its PRs).
  const WHO_CHIP = { you: ['●', 'waits on you', "It waits on you: see Who's waiting on me?"], check: ['◷', 'ticket check', 'The ticket check is running again'], ci: ['◷', 'CI runs', ''],
    reviewers: ['◌', 'with reviewers', 'Its pull requests wait on reviewers'], nobody: ['○', 'nobody on it', 'No agent, check, CI run or reviewer moves it'] };
  // SESSION_ACTS are the acts on a session, which a row's ⋯ names by it: 'Attach PROJ-12-9'.
  const SESSION_ACTS = new Set(['attach', 'resume', 'restart', 'resume-outside', 'sdetails']);
  const CHECK_RUNS = 'the ticket check'; // the by of an action waiting while the ticket check runs again (todayutil.actionQueue), and how the finding it carries begins
  const REVIEWS = '~reviews';            // the key of other people's PRs whose titles name none (todayutil.actionQueue)
  const GHOST = '<span class="tq-ghost">–</span>';
  const SEP = '<span class="td-sep">·</span>';

  const h = v => esc(String(v ?? ''));
  const list = v => (Array.isArray(v) ? v : []);
  const obj = v => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
  const clip = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
  const oneLine = s => String(s ?? '').split(/\s+/).filter(Boolean).join(' ');
  const plural = (n, word, many = word + 's') => `${n} ${n === 1 ? word : many}`;
  const isHTTP = v => /^https?:\/\/\S+$/i.test(String(v || ''));
  const typing = el => !!el && (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.isContentEditable);
  const when = t => { const d = new Date(t); return Number.isNaN(+d) ? String(t || '') : d.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }); };
  const ms = t => Date.parse(t || '') || 0;
  // time is an age that keeps itself current (updateTimes): 'wait' as every age on Today reads
  // (todayutil.waitAge), 'ago' with ago after it.
  const time = (t, fmt = 'wait', tip = '') => (t && !Number.isNaN(Date.parse(t)) ? `<span class="dash-time" data-t="${h(t)}" data-fmt="${fmt}"${tip ? ` data-tip="${h(tip)}"` : ''}></span>` : '');
  const chip = (text, tone = '', title = '') => `<span class="dash-chip${tone ? ' ' + tone : ''}"${title ? ` title="${h(title)}"` : ''}><span class="dc-text">${h(text)}</span></span>`;
  // pct places a share (0–1) of a span: '42.5%'.
  const pct = v => `${(Math.max(0, Math.min(1, v)) * 100).toFixed(1)}%`;
  // weekday names a logical day ('YYYY-MM-DD') by its weekday: 'Monday'.
  const weekday = d => new Date(u.dayStartAt(d)).toLocaleDateString([], { weekday: 'long' });
  // shortDay names a logical day as a column's tooltip does: 'Oct 14'.
  const shortDay = d => new Date(u.dayStartAt(d)).toLocaleDateString([], { month: 'short', day: 'numeric' });
  // jiraWords says a Jira status where a chip has little room: 'Deployed to QA' as 'on qa'.
  const jiraWords = s => (/^deployed to /i.test(s) ? 'on ' + s.slice('deployed to '.length).toLowerCase() : s);
  // dataAttrs are an item's data-* (an act's name, key, sid, path or url), what says which flow it runs
  // (act, td) or where it goes (href) and its label aside.
  const dataAttrs = a => Object.entries(a).filter(([k, v]) => !['act', 'td', 'href', 'label'].includes(k) && v != null && v !== '').map(([k, v]) => ` data-${k}="${h(v)}"`).join('');
  const prLink = (url, text, cls = 'td-ref', tip = url) => (u.isPR(url) ? `<a class="${cls}" href="${h(url)}" target="_blank" rel="noopener noreferrer" title="${h(tip)}">${h(text)}</a>` : `<span class="${cls}">${h(text)}</span>`);

  const st = {
    host: null, page: null, dayEl: null, chipsEl: null, gearEl: null, settings: null, bandEl: null, bandL: null, bandM: null, bandActs: null, askIn: null, gridEl: null,
    sheetEl: null, sheetParts: null, secs: {}, cards: {}, parts: {}, sheets: {}, sheet: null, gridAt: CARDS[0][0], waitAt: '',
    shown: false, autoArmed: 0, pointerDown: false, stale: false,
    today: null, todayErr: '', todayOff: false,
    tasks: null, tasksErr: '', tasksOff: false, taskSeq: 0,
    inbox: null, inboxErr: '', inboxOff: false, inboxAt: 0,
    history: null, historyErr: '', historyOff: false,
    brief: undefined, briefErr: '', briefBusy: false, models: null,
    pastTasks: new Map(), inflight: {}, timers: {}, rollover: 0, seenTimer: 0, refreshAt: null,
    seen: {}, tidied: new Map(), tidying: new Set(), kinds: new Map(), editing: null, expanded: new Set(), uploading: new Map(), groupsOpen: new Set(), open: new Set(),
    seedOff: new Set(), pendingDue: '', pop: null, undo: null, adds: new Map(),
  };

  // ---- requests

  // request sends a call, as JSON or as a form: {ok, status, json, text}, json null for a plain
  // message. A 401 goes to the login page as api() does.
  async function request(method, path, body) {
    const opts = { method, headers: {} };
    if (body instanceof FormData) opts.body = body;
    else if (body !== undefined) { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
    const res = await fetch('/api/' + path, opts);
    if (res.status === 401) { location.href = '/login.html' + location.hash; throw new Error('unauthorized'); }
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* a plain message */ }
    return { ok: res.ok, status: res.status, json, text: text.trim() || res.statusText };
  }
  const failed = err => ({ ok: false, status: 0, json: null, text: err.message });
  const said = r => oneLine((r.json && r.json.error) || r.text || 'request failed');

  // once runs a load unless the same one runs already, which it then answers with.
  function once(name, fn) {
    if (st.inflight[name]) return st.inflight[name];
    const p = Promise.resolve().then(fn).catch(err => console.error(err)).finally(() => { st.inflight[name] = null; });
    st.inflight[name] = p;
    return p;
  }

  // schedule runs a load again after ms while Today shows on a visible page.
  function schedule(name, ms, fn) {
    clearTimeout(st.timers[name]);
    st.timers[name] = active() ? setTimeout(() => { st.timers[name] = 0; if (active()) fn(); }, ms) : 0;
  }

  // ---- what shows

  const hostEl = () => (CB.dash && typeof CB.dash.todayHost === 'function' ? CB.dash.todayHost() : null);
  const viewIsToday = () => !!(CB.dash && typeof CB.dash.view === 'function' && CB.dash.view() === VIEW);
  const shown = () => !!st.host && st.host.isConnected && st.host.contains(st.page) && viewIsToday() && !!(CB.dash && CB.dash.visible && CB.dash.visible());
  const active = () => shown() && !document.hidden;
  const agentOn = () => !!(CB.agent && typeof CB.agent.briefing === 'function');
  const dashData = () => (CB.dash && typeof CB.dash.data === 'function' ? CB.dash.data() : null);
  const day = () => (st.today && st.today.day) || null;
  // taskDay is the day today's list is read for: the server's, or the browser's while the day
  // digest cannot answer.
  const taskDay = () => day() || (st.todayOff || st.todayErr ? u.dayKey(Date.now(), store.get(KEEP.dayStart, u.DAY_START)) : null);
  const task = id => list(st.tasks && st.tasks.items).find(i => i.id === id) || null;
  // folded reports whether a fold is closed: one of OPENABLE until today.opened lists it, another while
  // today.collapsed does.
  const folded = id => (OPENABLE.includes(id) ? !list(store.get(KEEP.opened, [])).includes(id) : list(store.get(KEEP.collapsed, FOLDED)).includes(id));
  // dayFrom is when the day started (the digest's today window, else the browser's day start): an
  // action waiting since before it is amber.
  function dayFrom() {
    const ds = store.get(KEEP.dayStart, u.DAY_START);
    return Date.parse(st.today?.windows?.today?.from) || u.dayStartAt(u.dayKey(Date.now(), ds), ds);
  }
  // period is How am I doing?'s period, as the viewer picked it last (today.period).
  const period = () => { const p = store.get(KEEP.period, PERIOD); return u.PERIODS[p] ? p : PERIOD; };
  const ticketOf = key => list(dashData() && dashData().tickets).find(t => t && t.key === key) || null;
  const knownPRs = () => {
    const ib = st.inbox || {}, out = [];
    for (const n of ['mine', 'requested', 'replied', 'quiet', 'activity']) for (const r of list(ib[n])) if (r && u.isPR(r.url)) out.push(r.url);
    for (const t of list(dashData() && dashData().tickets)) for (const r of list(t && t.repos)) if (r && r.pr && u.isPR(r.pr.url)) out.push(r.pr.url);
    return [...new Set(out)];
  };
  const projects = () => u.projectsOf(dashData());
  // secOf is the part of the page a control or row is in (data-sec): a card's id, a sheet body's
  // 'sheet-<id>', the day line or the band; today's list's card for none.
  const secOf = el => { const s = el && el.closest && el.closest('[data-sec]'); return s ? s.dataset.sec : 'list'; };
  const secEl = sec => st.secs[sec] || st.page;
  // sheetIs reports whether the sheet shows a card's detail.
  const sheetIs = id => !!st.sheet && st.sheet.id === id;

  // ---- mounting

  const div = (cls, html = '') => { const el = document.createElement('div'); el.className = cls; if (html) el.innerHTML = html; return el; };

  // build makes the page once: the day line with its chips and the settings gear, the band with its
  // Ask box, the grid of six question cards and the sheet with a body per card. Controls typed into
  // (Ask, the two Add a task boxes) and the gear, which the settings give the keyboard back to, are
  // built here and never repainted. The sheet sits beside the page, over the host's visible area.
  function build() {
    const root = div('td-root'), page = div('td-page');
    root.setAttribute('data-own-times', ''); // its ages are this page's (updateTimes), not the board's
    const dayLine = div('td-dayline', '<div class="td-day"></div><span class="spacer"></span><div class="td-chips"></div>' +
      `<button class="icon-btn td-gear" data-td="settings" title="Today settings" aria-label="Today settings" aria-haspopup="dialog">${ICON.gear}</button>`);
    dayLine.dataset.sec = 'day';
    [st.dayEl, st.chipsEl, st.gearEl] = ['.td-day', '.td-chips', '.td-gear'].map(s => dayLine.querySelector(s));
    st.bandEl = document.createElement('section');
    st.bandEl.className = 'tq-band hidden';
    st.bandEl.dataset.sec = 'band';
    st.bandEl.setAttribute('aria-label', 'Overseer');
    st.bandL = div('tq-band-l');
    st.bandM = div('tq-band-m');
    const right = div('tq-band-r'), ask = div('tq-ask', '<div class="tq-askbox"><input class="td-ask-in" data-td="ask-input" type="text" spellcheck="false" autocomplete="off" placeholder="Ask about your day…" aria-label="Ask the overseer about your day (/)">' +
      `<kbd class="tq-kbd" aria-hidden="true">/</kbd><button class="icon-btn" data-td="ask-send" title="Ask (Enter)" aria-label="Ask">${ICON.send}</button></div>` +
      `<div class="tq-asklist" role="group" aria-label="Quick questions">${u.quickAsks().map(q => `<button class="tq-askq-item" data-td="quick" data-q="${h(q)}">${h(q)}</button>`).join('')}</div>`);
    st.askIn = ask.querySelector('input');
    CB.attach?.intercept(st.askIn, files => CB.agent?.attach?.(files, { from: st.askIn }));
    st.bandActs = div('tq-band-acts');
    right.append(ask, st.bandActs);
    st.bandEl.append(st.bandL, st.bandM, right);
    st.gridEl = div('tq-grid');
    st.gridEl.setAttribute('role', 'group');
    st.gridEl.setAttribute('aria-label', 'Your day, a question a card: arrows move between them, Enter opens one');
    for (const [id, q] of CARDS) st.gridEl.appendChild(card(id, q));
    st.sheetEl = sheet();
    Object.assign(st.secs, { day: dayLine, band: st.bandEl });
    page.append(dayLine, st.bandEl, st.gridEl);
    root.append(page, st.sheetEl);
    wire(root);
    return root;
  }

  // card makes a question card (section.tq-card, data-q its id): its header (the question, a window
  // word, the card's own controls, ✦ to ask the overseer it, the link to its detail), then its lead,
  // its picture, a line before its items, its items and its footer, which the card's painter patches
  // (st.parts[id]). The waiting card's picture is the wait bars' axis and rows; the list card has its
  // Add a task box after that line.
  function card(id, q) {
    const sec = document.createElement('section');
    sec.className = 'tq-card';
    sec.dataset.q = id;
    sec.dataset.sec = id;
    sec.tabIndex = id === st.gridAt ? 0 : -1;
    sec.setAttribute('aria-labelledby', 'tqQ-' + id);
    sec.innerHTML = `<header class="tq-head"><h2 class="tq-q" id="tqQ-${id}">${h(q)}</h2><span class="tq-q-sub"></span><span class="spacer"></span><span class="tq-ctl"></span>` +
      `<button class="icon-btn tq-askq" data-td="card-ask" data-q="${id}" title="${h('Ask the overseer: ' + q)}" aria-label="${h('Ask the overseer: ' + q)}">${ICON.spark}</button>` +
      `<button class="tq-open" data-td="card-open" data-q="${id}" title="${h(`The detail of ${q}`)}"></button></header>` +
      `<div class="tq-lead${SMALL_LEADS.includes(id) ? ' sm' : ''}"></div><div class="tq-viz"></div><div class="tq-pre"></div><ul class="tq-items"></ul><footer class="tq-foot"></footer>`;
    const part = s => sec.querySelector(s), p = { sub: part('.tq-q-sub'), ctl: part('.tq-ctl'), open: part('.tq-open'), lead: part('.tq-lead'), viz: part('.tq-viz'), pre: part('.tq-pre'), items: part('.tq-items'), foot: part('.tq-foot') };
    if (id === 'yesterday') p.open.classList.add('bare'); // its copies say what it holds; the link is › alone
    if (id === 'waiting') {
      p.viz.innerHTML = '<div class="tw"><div class="tw-axis" aria-hidden="true"></div><ul class="tw-rows" aria-label="Who waits on you, and since when"></ul></div>';
      Object.assign(p, { tw: part('.tw'), axis: part('.tw-axis'), rows: part('.tw-rows') });
      p.foot.classList.add('two');
    }
    if (id === 'list') {
      const add = addBox('Add a task…  a key or PR links it, “by Friday” sets a deadline', true);
      p.pre.after(add);
      Object.assign(p, { add, addIn: add.querySelector('input'), addChip: add.querySelector('.td-add-chip') });
      p.items.classList.add('tq-tasks');
    }
    st.parts[id] = p;
    st.cards[id] = sec;
    st.secs[id] = sec;
    return sec;
  }

  // addBox is an Add a task box: the card's shows N, the sheet's says more; both take a deadline.
  const addBox = (placeholder, inCard) => div(`td-add ${inCard ? 'tq-add' : 'tq-sheet-add'}`, `<input class="td-add-in" data-td="add-input" type="text" spellcheck="false" autocomplete="off" maxlength="${u.TEXT_MAX * 2}" placeholder="${h(placeholder)}" aria-label="Add a task (N)">` +
    (inCard ? '<kbd class="tq-kbd" aria-hidden="true">N</kbd>' : '') +
    `<button class="icon-btn td-add-due" data-td="add-due" title="Deadline of the task to add" aria-label="Deadline of the task to add">${ICON.calendar}</button><span class="td-add-chip"></span>`);

  // sheet makes the detail sheet (aside.tq-sheet), one for every card: its head (the question, a line
  // of counts, the sheet's own controls, ✕), then a body per card (st.sheets[id]), built once, of
  // which the open one shows.
  function sheet() {
    const el = document.createElement('aside');
    el.className = 'tq-sheet hidden';
    el.dataset.sec = 'sheet';
    el.setAttribute('aria-labelledby', 'tqSheetHead');
    st.secs.sheet = el;
    el.innerHTML = '<header class="tq-sheet-head"><div class="tq-sheet-row"><h2 id="tqSheetHead"></h2><span class="spacer"></span><span class="tq-sheet-ctl"></span>' +
      `<button class="icon-btn" data-td="sheet-close" title="Close (Esc)" aria-label="Close the detail">${ICON.x}</button></div><div class="tq-sheet-sub"></div></header>`;
    st.sheetParts = { title: el.querySelector('h2'), ctl: el.querySelector('.tq-sheet-ctl'), sub: el.querySelector('.tq-sheet-sub') };
    for (const [id] of CARDS) {
      const body = div('tq-sheet-body hidden');
      body.dataset.sec = 'sheet-' + id;
      body.innerHTML = SHEET_BODIES[id];
      st.secs['sheet-' + id] = body;
      st.sheets[id] = Object.fromEntries([...body.querySelectorAll('[data-part]')].map(n => [n.dataset.part, n]));
      el.appendChild(body);
    }
    const add = addBox('Add a task… (a key or PR link links it, “by Friday” sets its deadline)', false);
    st.sheets.list.add.replaceWith(add);
    Object.assign(st.sheets.list, { add, addIn: add.querySelector('input'), addChip: add.querySelector('.td-add-chip') });
    return el;
  }

  // keyStrip is a sheet's line of the keys it takes: each its keys, a chord's held with the next
  // ('Shift+F10': Shift + F10), and what they do.
  const keyStrip = keys => `<div class="tq-keys" aria-hidden="true">${keys.map(([k, what]) => `<span>${k.map(x => (x.length > 1 ? x.split('+') : [x]).map(c => `<kbd>${c}</kbd>`).join('+')).join('')} ${what}</span>`).join('')}</div>`;
  // SHEET_BODIES are the sheet's bodies, a card each, their parts named (data-part).
  const SHEET_BODIES = {
    waiting: '<ul class="td-list tq-slist" data-part="list"></ul>' + keyStrip([[['↑', '↓'], 'move'], [['Enter'], 'act'], [['Space'], 'open'], [['Shift+F10'], 'menu'], [['+'], "add to today's list"], [['Esc'], 'close']]),
    wrap: '<div class="td-msg" data-part="msg"></div><ul class="td-list" data-part="list"></ul><div class="tq-sfoot" data-part="foot"></div>',
    list: '<div data-part="add"></div><div class="td-msg" data-part="msg"></div><h3 class="tq-sh" data-part="openHead"></h3><ul class="td-list td-tasks" data-part="open"></ul>' +
      '<div data-part="suggs"></div><h3 class="tq-sh" data-part="doneHead"></h3><ul class="td-list td-tasks td-done" data-part="done"></ul>' +
      keyStrip([[['N'], 'add'], [['Space'], 'check'], [['Enter'], 'edit'], [['Alt+↑', '↓'], 'move'], [['Del'], 'delete'], [[], 'drop files on a task']]),
    aging: '<ul class="td-list" data-part="list"></ul><div class="tq-sfoot" data-part="foot"></div>',
    yesterday: '<div class="tq-tabs" data-part="tabs"></div><div data-part="body"></div>',
    metrics: '<div class="tq-tiles six" data-part="tiles"></div><div data-part="table"></div>',
  };

  // mount puts the page into the board's host, again when the board made a new one.
  function mount() {
    const el = hostEl();
    if (!el) return false;
    if (!st.page) st.page = build();
    if (el !== st.host) {
      if (st.host) st.host.removeEventListener('scroll', placeSheet);
      st.host = el;
      el.replaceChildren(st.page);
      el.addEventListener('scroll', placeSheet, { passive: true });
      sheetSizer.disconnect();
      sheetSizer.observe(el);
    } else if (!el.contains(st.page)) el.replaceChildren(st.page);
    return true;
  }

  // placeSheet keeps the open sheet over the host's visible area, as the host scrolls and resizes.
  function placeSheet() {
    if (!st.sheet || !st.host) return;
    st.sheetEl.style.top = st.host.scrollTop + 'px';
    st.sheetEl.style.height = st.host.clientHeight + 'px';
  }
  const sheetSizer = new ResizeObserver(() => placeSheet());

  // sync follows the board: mounts the page, and starts or stops Today as it shows or hides.
  function sync() {
    const was = st.shown;
    if (!mount()) { if (was) onHide(); st.shown = false; return; }
    const now = shown();
    st.shown = now;
    if (now && !was) onShow();
    else if (!now && was) onHide();
    if (now) render();
  }

  function onShow() {
    st.seen = obj(store.get(KEEP.seen, {}));
    armAuto();
    clearTimeout(st.seenTimer);
    st.seenTimer = setTimeout(keepSeen, SEEN_DELAY);
    refresh();
  }

  // armAuto records a look at Today, which the automatic briefing waits for: Today showing, or the
  // user coming back to a page that shows it. Polls and the rollover timer never record one.
  function armAuto() {
    st.autoArmed = Date.now();
  }

  function onHide() {
    for (const name of Object.keys(st.timers)) clearTimeout(st.timers[name]);
    clearTimeout(st.seenTimer);
    keepSeen();
    closePop();
    closeSettings(false);
  }

  // refresh reads everything Today shows again; the board's poll is not one of them. What is read for
  // the day waits for the digest the first time; the inbox and the history need no day.
  async function refresh() {
    const first = loadToday();
    loadInbox();
    loadHistory();
    if (!day()) await first;
    loadTasks();
    loadBriefing();
    loadPast();
  }

  // keepSeen counts the PRs shown as seen (today.seen) for the next visit's new marks.
  function keepSeen() {
    if (st.inbox) store.set(KEEP.seen, u.seenRows(store.get(KEEP.seen, {}), st.inbox));
  }

  // ---- loading

  // loadToday reads the day digest; fresh waits out a read on its way, which may have left before
  // the day's start changed, and reads it again.
  async function loadToday(fresh = false) {
    if (fresh && st.inflight.today) { await st.inflight.today; return loadToday(true); }
    return once('today', async () => {
      const r = await request('GET', 'today').catch(failed);
      const before = day();
      if (r.status === 404) { st.todayOff = true; st.todayErr = ''; }
      else if (!r.ok || !r.json || !r.json.day) st.todayErr = said(r);
      else {
        st.today = r.json;
        st.todayErr = '';
        st.todayOff = false;
        if (/^\d{2}:\d{2}$/.test(r.json.dayStart || '')) store.set(KEEP.dayStart, r.json.dayStart);
        scheduleRollover();
        if (before && before !== r.json.day) newDay();
      }
      badge();
      render();
      checkAutoBrief();
      schedule('today', TODAY_EVERY, loadToday);
    });
  }

  // newDay forgets what belonged to the day before, once the server's day moved on: its list, its
  // briefing and the errors reading them; the history reads its new day.
  function newDay() {
    st.tidied.clear();
    st.editing = null;
    st.pendingDue = '';
    st.seedOff.clear();
    st.pastTasks.clear();
    st.tasks = null;
    st.tasksErr = '';
    st.brief = undefined;
    st.briefErr = '';
    loadTasks();
    loadPast();
    loadBriefing();
    loadHistory();
  }

  // scheduleRollover reads the day digest again once the next day starts (nextDayAt).
  function scheduleRollover() {
    clearTimeout(st.rollover);
    const at = Date.parse((st.today && st.today.nextDayAt) || '');
    if (!at) return;
    st.rollover = setTimeout(() => { st.rollover = 0; if (active()) loadToday(); }, Math.max(0, at - Date.now()) + ROLLOVER_PAD);
  }

  // loadTasks reads today's list. A read is the day's own: one for the day before that is still on
  // its way neither stands in for it nor, once it answers, counts.
  async function loadTasks() {
    const d = taskDay();
    if (!d) return undefined;
    return once('tasks@' + d, async () => {
      const seq = st.taskSeq;
      const r = await request('GET', 'today/tasks?day=' + encodeURIComponent(d)).catch(failed);
      if (d !== taskDay()) return;
      if (r.status === 404 && !(r.json && r.json.error)) st.tasksOff = true;
      else if (!r.ok || !r.json || !Array.isArray(r.json.items)) st.tasksErr = said(r);
      else if (seq === st.taskSeq) { setTasks(r.json); st.tasksErr = ''; st.tasksOff = false; }
      render();
      checkAutoBrief();
      schedule('tasks', TASKS_EVERY, loadTasks);
    });
  }

  // setTasks takes a day's list as the server answered it, forgetting the tidies and edits of tasks
  // that are gone.
  function setTasks(tl) {
    st.tasks = tl;
    const ids = new Set(list(tl.items).map(i => i.id));
    for (const id of [...st.tidied.keys()]) if (!ids.has(id)) st.tidied.delete(id);
    for (const id of [...st.expanded]) if (!ids.has(id)) st.expanded.delete(id);
    if (st.editing && !ids.has(st.editing.id)) st.editing = null;
  }

  // loadPast reads the task lists of the yesterday window's days (those the digest says hold tasks),
  // which the standup's finished tasks come from. Only days with a file are read, so no read carries
  // tasks over.
  function loadPast() {
    const groups = list(st.today && st.today.recap && st.today.recap.yesterday && st.today.recap.yesterday.groups);
    for (const g of groups.filter(x => x && x.kind === 'tasks')) {
      for (const d of list(g.days).map(x => x && x.day).filter(Boolean)) {
        if (st.pastTasks.has(d) || d === taskDay()) continue;
        st.pastTasks.set(d, null);
        request('GET', 'today/tasks?day=' + encodeURIComponent(d)).then(r => {
          if (r.ok && r.json && Array.isArray(r.json.items)) { st.pastTasks.set(d, r.json); render(); } else st.pastTasks.delete(d);
        }).catch(() => st.pastTasks.delete(d));
      }
    }
  }
  // pastLists are the past days' lists read so far, day → list.
  const pastLists = () => Object.fromEntries([...st.pastTasks].filter(([, v]) => v));

  // loadInbox reads the PR inbox (fresh: GitHub read again), whose actions Who's waiting on me? and
  // the badge count too. Before the profile is in it reads nothing and says nothing of GitHub, so that
  // the generic defaults never latch it off; the profile's arrival reads it (cb:profile).
  async function loadInbox(fresh = false) {
    if (!P.isLoaded()) return;
    if (!P.feature('github')) { st.inboxOff = true; return; }
    if (fresh && st.inflight.inbox) { await st.inflight.inbox; return loadInbox(true); }
    return once('inbox', async () => {
      const r = await request('GET', 'inbox' + (fresh ? '?fresh=1' : '')).catch(failed);
      if (r.status === 404) st.inboxOff = true;
      else if (!r.ok || !r.json) st.inboxErr = said(r);
      else { st.inbox = r.json; st.inboxErr = ''; st.inboxOff = false; }
      st.inboxAt = Date.now();
      badge();
      render();
      checkAutoBrief();
      schedule('inbox', st.inbox && st.inbox.refreshing ? INBOX_BUSY : INBOX_EVERY, loadInbox);
    });
  }

  // loadHistory reads the history How am I doing? draws (GET /api/today/history), again every
  // HISTORY_EVERY, and sooner while GitHub's part of it is being read back.
  async function loadHistory() {
    return once('history', async () => {
      const r = await request('GET', 'today/history').catch(failed);
      if (r.status === 404) { st.historyOff = true; st.historyErr = ''; }
      else if (!r.ok || !r.json || !Array.isArray(r.json.days)) st.historyErr = said(r);
      else { st.history = r.json; st.historyErr = ''; st.historyOff = false; }
      render();
      const busy = ['pending', 'running'].includes(obj(st.history && st.history.github).backfill);
      schedule('history', busy ? HISTORY_BUSY : HISTORY_EVERY, loadHistory);
    });
  }

  // loadBriefing reads the day's briefing, a read of the day's own as loadTasks does it: the server's
  // day, or the browser's while the day digest cannot answer.
  async function loadBriefing() {
    if (!agentOn()) { st.brief = null; return undefined; }
    const d = taskDay();
    if (!d) return undefined;
    return once('brief@' + d, async () => {
      try {
        const b = await CB.agent.briefing(d);
        if (d !== taskDay()) return;
        st.brief = b || null;
        st.briefErr = '';
      } catch (err) { st.briefErr = oneLine(err && err.message ? err.message : err); }
      render();
      checkAutoBrief();
      const running = st.brief && st.brief.briefing && st.brief.briefing.status === 'running';
      schedule('brief', running ? BRIEF_RUNNING : BRIEF_IDLE, loadBriefing);
    });
  }

  // loadModels asks once which model each agent's default runs, which the Brief menu names.
  function loadModels() {
    if (st.models) return;
    st.models = wtutil.modelDefaults(null);
    request('GET', 'agent/models').then(r => { if (r.ok && r.json) st.models = wtutil.modelDefaults(r.json); }).catch(() => { st.models = null; });
  }

  // ---- the badge

  // badge gives the Today tab the count of the actions waiting on you, on every poll whatever the
  // view; those of the PR inbox once it was read, its tip saying when it was not yet (GitHub still
  // being read for the first time, with nothing held, is not read).
  function badge() {
    if (!CB.dash || typeof CB.dash.badge !== 'function') return;
    const q = u.actionQueue(dashData(), st.inbox, { statusSince: obj(st.today && st.today.statusSince) });
    CB.dash.badge(VIEW, u.badgeCount(q), u.badgeTip(q, { inboxRead: u.inboxAnswered(st.inbox) || st.inboxOff }));
  }

  // ---- the overseer

  // checkAutoBrief briefs on the first look at Today (armAuto) on a day that has no briefing yet,
  // unless Today settings turn it off (today.autoBrief); once a day per browser, never on a timer
  // (POST /api/agent/briefing keeps several tabs from briefing twice). todayutil.autoBrief decides:
  // the look waits until the page knows its day and what the briefing reads, and drops when it came
  // before that day started.
  function checkAutoBrief() {
    const what = u.autoBrief({ armedAt: st.autoArmed, now: Date.now(), today: st.today, brief: st.brief, listRead: listRead(), inboxRead: inboxRead(),
      on: store.get(KEEP.autoBrief, true) !== false, briefedDay: obj(store.get(KEEP.autoBriefed, null)).day || '' });
    if (what === u.AUTO.wait) return;
    st.autoArmed = 0;
    if (what !== u.AUTO.brief || !(CB.agent && typeof CB.agent.brief === 'function')) return;
    store.set(KEEP.autoBriefed, { day: day(), conv: '' });
    brief(false, true);
  }

  // listRead and inboxRead report whether today's list and the PR inbox answered, with what they hold
  // or why they cannot.
  const listRead = () => (!!st.tasks && st.tasks.day === day()) || !!st.tasksErr || st.tasksOff;
  const inboxRead = () => st.inboxOff || !!st.inboxErr || u.inboxAnswered(st.inbox);

  // brief asks for the day's briefing (force: a new one) with the agent, model and effort of the
  // Brief menu; the Agent tab shows it as it is written, but the automatic one (auto), which leaves
  // the panel and the keyboard as they are.
  async function brief(force, auto = false) {
    if (!CB.agent || typeof CB.agent.brief !== 'function') { toast('The overseer is not available here'); return; }
    st.briefBusy = true;
    render();
    const pick = wtutil.walkPick(store.get(KEEP.brief, null));
    let res;
    try { res = await CB.agent.brief({ force, auto, ...pick }); } catch (err) { res = { status: 'error', error: err && err.message ? err.message : String(err) }; }
    st.briefBusy = false;
    res = obj(res);
    if (res.status === 'off') st.brief = null;
    else if (res.status === 'error') toast(`Cannot brief: ${oneLine(res.error) || 'the overseer did not answer'}`, 6000);
    const b = obj(res.briefing && (res.briefing.briefing || res.briefing));
    if (auto && res.status === 'started' && b.conv) store.set(KEEP.autoBriefed, { day: day(), conv: b.conv });
    loadBriefing();
  }

  // ask puts a question to the overseer in the Agent tab; the box it was typed in (from) keeps it
  // until the tab took it.
  async function ask(text, from = null) {
    const q = oneLine(text);
    if (!q || !CB.agent || typeof CB.agent.ask !== 'function') return;
    let took;
    try { took = await CB.agent.ask(q); } catch (err) { toast(`Cannot ask: ${err && err.message ? err.message : err}`, 6000); return; }
    if (from && took !== false && oneLine(from.value) === q) from.value = '';
  }

  // briefMenu is the Brief ▾ menu: the agent, model and effort briefings run with (today.brief).
  function briefMenu(anchor) {
    if (!CB.menu) return;
    loadModels();
    const s = wtutil.walkSettings(store.get(KEEP.brief, null)), agent = s.agent, cur = s[agent];
    const d = obj(st.models && st.models[agent]), known = d.agent || d.own || '';
    const pick = patch => { store.set(KEEP.brief, wtutil.pickWalk(store.get(KEEP.brief, null), patch)); render(); };
    CB.menu.openAt(anchor, [
      { label: 'Agent', sub: wtutil.agentLabel(agent), items: wtutil.AGENTS.map(a => ({ label: wtutil.agentLabel(a), checked: a === agent, action: () => pick({ agent: a }) })) },
      { label: 'Model', sub: wtutil.modelLabel(agent, cur.model, known), items: () => wtutil.modelChoices(agent, cur.model, known).map(m => ({ label: m.label, sub: m.sub, checked: m.on, action: () => pick({ model: m.id }) })) },
      { label: 'Effort', sub: cur.effort || 'Default', items: ['', ...wtutil.effortsOf(agent)].map(e => ({ label: e || 'Default', checked: e === cur.effort, action: () => pick({ effort: e }) })) },
    ]);
  }

  // ---- rendering

  const selecting = () => { const s = getSelection(); return !!s && !s.isCollapsed && !!st.page && st.page.contains(s.anchorNode); };

  // render repaints what changed while Today shows. It waits while a button is held or text is
  // selected in the page, so a poll never swallows a click or a selection, and gives the focus back
  // at once to the control a repaint replaced.
  function render() {
    if (!st.page || !shown()) return;
    if (st.pointerDown || selecting()) { st.stale = true; return; }
    st.stale = false;
    const spot = focusSpot();
    const m = model();
    st.adds = new Map();
    paintDay(m);
    paintBand(m);
    paintWaitCard(m);
    paintWrapCard(m);
    paintListCard(m);
    paintAgingCard(m);
    paintYesterdayCard(m);
    paintMetricsCard(m);
    paintSheet(m);
    if (devEnvPopOpen()) patch(st.pop.body, devEnvPopHTML(m));
    refocus(spot);
    updateTimes();
  }

  // model is what this paint shows, worked out once: the actions waiting on you (queue, null before
  // the board answers) and the group of each (groupOf), the tickets in progress beside them (prog),
  // the PR inbox by ticket (board), the tickets' labels, the suggestions for today's list; and each
  // card's own: the agents, the wait bars, the ladder, the aging chart, yesterday, the tiles, the plan
  // and the dev env's lock.
  function model() {
    const data = dashData(), now = Date.now(), statusSince = obj(st.today && st.today.statusSince), journalSince = (st.today && st.today.journal && st.today.journal.since) || '';
    const from = dayFrom(), dayStart = (st.today && st.today.dayStart) || store.get(KEEP.dayStart, u.DAY_START);
    const queue = data ? u.actionQueue(data, st.inbox, { statusSince, journalSince, now, dayFrom: from, seen: st.seen }) : null;
    const all = u.suggestions(data, st.inbox, st.tasks, { now }), labels = u.ticketLabels(list(data && data.tickets));
    const prog = u.progressView(data, queue || EMPTY_QUEUE, { inbox: st.inbox, statusSince, journalSince, now });
    const groupOf = new Map();
    for (const g of queue ? [...queue.groups, ...queue.flightOnly] : []) for (const a of [...g.rows, ...g.flight]) groupOf.set(a.id, g);
    const b = st.brief && st.brief.briefing;
    return { data, now, queue, statusSince, journalSince, prog, labels, all, open: u.openSuggestions(all, st.tasks), byId: new Map(all.map(s => [s.id, s])), groupOf,
      board: u.prBoard(st.inbox, data, { seen: st.seen }),
      agents: data && queue ? u.agentStrip(data, queue, { now }) : null,
      wait: u.waitView(queue, { inbox: st.inbox, labels, now, dayFrom: from }),
      wrap: u.wrapUp(st.inbox, prog.footer, { labels, now }),
      aging: data ? u.agingView(data, { inbox: st.inbox, statusSince, journalSince, startedAt: obj(st.today && st.today.startedAt), now, dayStart, dayFrom: from }) : null,
      yday: u.yesterdayView({ today: st.today, inbox: st.inbox, data, tasks: st.tasks, pastTasks: pastLists() }),
      tput: st.history ? u.throughput(st.history, { period: period() }) : [],
      plan: u.planView(b && b.text, queue || EMPTY_QUEUE, { inbox: st.inbox, data, at: b && (b.startedAt || b.finishedAt), statusSince }),
      devEnv: u.devEnvView(data, st.today && st.today.lockDay, { now }) };
  }

  // patch sets an element's content; when only times differ it moves them along in place.
  function patch(node, html) {
    const { shape, times } = dashutil.splitTimes(html);
    if (node._shape !== shape) { node.innerHTML = html; node._shape = shape; return; }
    const spans = node.querySelectorAll('[data-t]');
    times.forEach((t, i) => { if (spans[i] && spans[i].dataset.t !== t) spans[i].dataset.t = t; });
  }

  const tpl = document.createElement('template');
  const fromHTML = html => { tpl.innerHTML = html; return tpl.content.firstElementChild; };

  // patchList makes a list's children the rows ({id, html}, each root carrying data-id) in order,
  // keeping the elements whose markup is unchanged.
  function patchList(box, rows) {
    const old = new Map([...box.children].map(c => [c.dataset.id, c]));
    let prev = null;
    for (const { id, html } of rows) {
      let node = old.get(id);
      old.delete(id);
      const { shape, times } = dashutil.splitTimes(html);
      if (!node || node._shape !== shape) {
        const fresh = fromHTML(html);
        fresh._shape = shape;
        if (node) node.replaceWith(fresh);
        node = fresh;
      } else {
        const spans = node.querySelectorAll('[data-t]');
        times.forEach((t, i) => { if (spans[i] && spans[i].dataset.t !== t) spans[i].dataset.t = t; });
      }
      const at = prev ? prev.nextElementSibling : box.firstElementChild;
      if (node !== at) box.insertBefore(node, at);
      prev = node;
    }
    for (const n of old.values()) n.remove();
  }

  // updateTimes writes the ages of the page: as every age on Today reads (todayutil.waitAge: 31h, not
  // 1d), with ago after it where its format says so.
  function updateTimes() {
    const now = Date.now();
    for (const t of st.page.querySelectorAll('[data-t]')) {
      const v = t.dataset.t, age = u.waitAge(v, now);
      const text = t.dataset.fmt !== 'ago' ? age : Date.parse(v) > now ? dashutil.ago(v, now) : u.waitAgo(v, now);
      const tip = (t.dataset.tip ? t.dataset.tip + ' ' : '') + when(v);
      if (t.textContent !== text) t.textContent = text;
      if (t.title !== tip) t.title = tip;
    }
  }

  // FOCUS_KEYS are the data-* that tell a control from the others of its row, which a repaint keeps.
  const FOCUS_KEYS = ['td', 'act', 'key', 'name', 'path', 'sid', 'tab', 'fold', 'rid', 'add', 'sid2', 'q', 'p', 'aid', 'at'];

  // focusSpot records the focused control, so that a repaint replacing it can give the keyboard to
  // its successor: the part of the page it is in, its row and a selector for the control in it.
  function focusSpot() {
    const a = document.activeElement;
    if (!a || !st.page.contains(a)) return null;
    const row = a.closest('[data-id]'), sec = a.closest('[data-sec]');
    const sel = FOCUS_KEYS.filter(k => a.dataset && a.dataset[k]).map(k => `[data-${k}="${CSS.escape(a.dataset[k])}"]`).join('');
    return { node: a, row: row && row.dataset.id, sec: sec && sec.dataset.sec, sel, isRow: a === row };
  }

  // refocus gives the keyboard back after a repaint: to the focused control again when patchList only
  // moved it (rows before it went or changed places, and moving an element takes the focus from it),
  // else to the control that replaced it, in the same part of the page.
  function refocus(spot) {
    if (!spot || document.activeElement === spot.node) return;
    if (spot.node.isConnected) {
      const lost = !document.activeElement || document.activeElement === document.body;
      if (lost && spot.node.getClientRects().length) spot.node.focus({ preventScroll: true });
      return;
    }
    const scope = (spot.sec && st.secs[spot.sec]) || st.page;
    const row = spot.row ? scope.querySelector(`[data-id="${CSS.escape(spot.row)}"]`) : null;
    const same = spot.sel ? (row || scope).querySelector(spot.sel) : null;
    const target = spot.isRow ? row : same || row;
    if (target && target.getClientRects().length) target.focus({ preventScroll: true });
  }

  // addButton is + Today on a row: the task it adds, a suggestion's when one matches the row; off,
  // its tooltip says why.
  function addButton(key, payload, m) {
    const s = payload.suggestion && m.byId.get(payload.suggestion);
    const add = s ? { text: s.text, ref: s.ref, suggestion: s.id, source: 'suggested' } : { text: payload.text, ref: payload.ref, source: 'typed' };
    if (!add.text) return '';
    st.adds.set(key, add);
    const on = s && list(st.tasks && st.tasks.items).some(i => i.suggestion === s.id);
    const tip = on ? 'On today\'s list already' : canEdit() ? `Add to today's list: ${add.text}` : 'Today\'s list cannot take a task now';
    return `<button class="tbtn td-today" data-td="today" data-add="${h(key)}" title="${h(tip)}" aria-label="Add to today's list"${on || !canEdit() ? ' disabled' : ''}>+ Today</button>`;
  }

  const canEdit = () => !!st.tasks && !st.tasks.readOnly && !st.tasksErr && !st.tasksOff;

  // lead is a card's lead: its number, what it counts, and a fact on the right.
  const lead = (num, label, right = '') => `<span class="tq-num">${num}</span><span class="tq-num-label">${label}</span>${right ? `<span class="spacer"></span><span class="tq-lead-r">${right}</span>` : ''}`;
  const okMark = `<span class="tq-ok">${ICON.check}</span>`;
  // openText is a card's link to its detail: what it says, then ›.
  const openText = text => `${text ? h(text) : ''}${ICON.chev}`;

  // ---- the day line

  // paintDay writes the day and its yesterday, then the chips: the agents (once the board answers),
  // the dev env's lock, with a dev env, and GitHub, while it is on.
  function paintDay(m) {
    const t = st.today;
    if (!t) {
      const err = st.todayErr || (st.todayOff ? 'the day digest is not available here' : '');
      patch(st.dayEl, `<b>${h(new Date().toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' }))}</b>` +
        (err ? ` <span class="td-dim" title="${h(err)}">· day window unknown</span>` : ' <span class="td-dim">· reading the day…</span>'));
    } else {
      const w = obj(t.windows && t.windows.yesterday), since = t.journal && t.journal.since, label = u.windowLabel(w);
      const tip = [since ? `Recorded since ${u.dayTime(since)}; earlier events are rebuilt (≈)` : 'Nothing is recorded yet: the day is rebuilt (≈)', u.windowTip(w)].filter(Boolean).join('; ');
      patch(st.dayEl, `<span title="${h(tip)}"><b>${h(t.label)}</b>${label ? ` <span class="td-dim">· yesterday = ${h(label)}</span>` : ''}</span>`);
    }
    patch(st.chipsEl, (m.agents ? agentsChip(m.agents, m) : '') + (m.data && envName() ? devEnvChip(m.devEnv) : '') + githubChip());
  }

  const sessionNames = ss => ss.map(s => dashutil.sessionName(s) || s.name || String(s.id || '').slice(0, 8)).join(', ') || 'none';

  // agentsChip is the agents of the day line (todayutil.agentStrip): working, stuck when any, waiting
  // and at your turn with the oldest of each, which shows the Board filtered to them.
  function agentsChip(a, m) {
    const tip = [`Working: ${sessionNames(a.working)}`, a.stuck.length ? `Stuck (working, no transcript write for 15 minutes): ${sessionNames(a.stuck)}` : '',
      `Waiting for you: ${sessionNames(a.waiting)}`, `At your turn: ${sessionNames(a.turn)}`, a.quiet.length ? `Gone quiet, not counted: ${sessionNames(a.quiet)}` : '',
      'Click: the Board, filtered to these sessions'].filter(Boolean).join('\n');
    const oldest = (since, kind) => (since ? `<span class="tq-age-s" data-tone="${h(u.ageTone(kind, since, m.now, dayFrom()))}">${time(since, 'wait', 'The oldest since')}</span>` : '');
    const pair = (state, n, words, extra = '') => `<span class="tq-pair${state === 'stuck' ? ' stuck' : ''}">${dot(state)}<b>${n}</b> ${words}${extra}</span>`;
    return `<button class="tq-stat" data-act="view" data-view="board" data-filter="waiting,turn,working" title="${h(tip)}">${pair('working', a.working.length, 'working')}` +
      (a.stuck.length ? pair('stuck', a.stuck.length, 'stuck') : '') + pair('waiting', a.waiting.length, 'waiting', oldest(a.oldest.waiting, 'waiting')) +
      pair('turn', a.turn.length, 'your turn', oldest(a.oldest.turn, 'turn')) + '</button>';
  }

  const devEnvPopOpen = () => !!(st.pop && st.pop.kind === 'devenv');
  const lockDay = () => (st.today && st.today.lockDay) || null;
  // buildWords says the build the dev env runs (devEnvView's deployed): "PROJ-12's web build".
  const buildWords = d => `${d.ticket}'s ${list(d.apps).join(', ')} build`.replace(/'s {2}build$/, "'s build");

  // devEnvChip is the dev env's lock on the day line (todayutil.devEnvView): free with whom it goes to next
  // (not one passed over), else its holder and since when (handed over while its session has yet to take
  // it up; its session gone), amber while someone waits for it or its hold ran out, and how many wait (or
  // are only passed over); it opens the lock's popover.
  function devEnvChip(s) {
    const l = s.lock, n = s.waiting ? ` · ${s.waiting} waiting` : s.passed ? ` · ${s.passed} passed over` : '';
    const held = !l ? '' : s.state === 'expired' ? 'ran out' : s.gone ? 'session gone' : s.hold === 'pending' ? `handed over ${time(l.since, 'wait', 'Handed over at')}` : time(l.since, 'wait', 'Held since');
    const body = !l ? `${ICON.lockOpen}<b>${h(envName())} free</b><span class="tq-dim">${s.next ? `next ${h(s.next.ticket)}` : s.passed ? `${s.passed} passed over` : 'queue empty'}</span>`
      : `${ICON.lock}<b>${h(l.ticket)}</b><span class="tq-dim">${held}${n}</span>`;
    return `<button class="tq-stat tq-devenv" data-td="devenv-pop" data-state="${h(s.state)}" aria-haspopup="dialog" aria-expanded="${devEnvPopOpen()}" title="${h(devEnvTip(s))}">${body}</button>`;
  }

  // SITS_SAY says what the holder of the lock (key) sits on it by (todayutil.devEnvView's why).
  const SITS_SAY = { waiting: k => `${k}'s session waits on you`, turn: k => `${k}'s session is at your turn`, gone: k => `${k}'s session is gone: Release hands the lock on`,
    untold: k => `Workbench could not tell ${k}'s session the lock is its own` };

  // handedWords say a lock handed over and not taken up yet (s: devEnvView's): 'PROJ-12 was handed the
  // dev lock at 10:05 while its wait wasn't running; its session has until 10:20 to take it up, which
  // Workbench tells it'.
  const handedWords = s => [`${s.lock.ticket} was handed the ${envName()} lock`, s.lock.since ? 'at ' + u.hhmm(s.lock.since) : '', s.idleGrant ? "while its wait wasn't running" : '']
    .filter(Boolean).join(' ') + (s.lock.expires ? `; its session has until ${u.hhmm(s.lock.expires)} to take it up${s.idleGrant ? ', which Workbench tells it' : ''}` : '');

  // sessionWords say how the holder's session stands (s: devEnvView's), since when; '' from an older server.
  const sessionWords = s => (!s.session ? '' : s.gone ? `Its session is gone${s.session.since ? ' since ' + u.hhmm(s.session.since) : ''}`
    : `${s.session.name || 'Its session'} ${s.session.text}${s.session.since ? ' since ' + u.hhmm(s.session.since) : ''}`);

  // devEnvTip is the lock chip's tooltip: the lock now (handed over), its holder's session, the build on
  // the dev env, who waits and what the holder sits on it by, who is parked, and today's holds.
  function devEnvTip(s) {
    const l = s.lock, d = s.deployed, name = envName();
    const head = !l ? `${name} is free${s.freeSince ? ' since ' + u.hhmm(s.freeSince) : ''}` : s.state === 'expired' ? `${l.ticket}'s hold on the ${name} lock ran out${l.expires ? ' at ' + u.hhmm(l.expires) : ''}`
      : s.hold === 'pending' ? handedWords(s)
        : `${l.ticket} holds the ${name} lock${l.since ? ' since ' + u.hhmm(l.since) : ''}${l.expires ? ', until ' + u.hhmm(l.expires) : ''}`;
    const waits = s.queue.length ? `${s.waiting} waiting${s.next ? `, next ${s.next.ticket}` : ''}${s.passed ? `, ${s.passed} passed over` : ''}${s.why ? `; ${SITS_SAY[s.why](l.ticket)}` : ''}` : '';
    const today = lockDay() ? `Today: ${plural(s.holds.length, 'hold')}, ${u.spanWords(s.held)} held, ${s.expired} ran out${s.lapsed ? `, ${s.lapsed} handed over and not taken up` : ''}` : '';
    const parked = list(s.parked).length ? `${s.parked.length} parked: ${s.parked.map(w => w.ticket).join(', ')}` : '';
    return [`${head}${d ? `; ${buildWords(d)} runs on it (deployed ${u.hhmm(d.at)})` : ''}.`, l && s.state !== 'expired' ? sessionWords(s) : '', waits, parked, today, "Click: today's holds and the queue"]
      .filter(Boolean).join('\n');
  }

  // githubChip is GitHub on the day line: how long ago it was read and whether it is being read
  // again, which reads it again; while it is checked for the first time, off here, or failing (its
  // reason in the tooltip, which Retry tries again). With GitHub off there is none.
  function githubChip() {
    const ib = st.inbox;
    if (!P.feature('github')) return '';
    if (st.inboxOff) return `<span class="tq-stat tq-gh" data-state="off" title="GitHub needs the terminals, which are off here">${ICON.pr}GitHub off here</span>`;
    const why = st.inboxErr || (ib && ib.error);
    if (why) {
      return `<button class="tq-stat tq-gh" data-state="error" data-td="${st.inboxErr ? 'inbox-retry' : 'inbox-refresh'}" title="${h(`Cannot read GitHub: ${why}\nClick: try again`)}">${ICON.pr}<span><b>GitHub:</b> error · Retry</span></button>`;
    }
    if (!ib || !ib.fetchedAt) return `<span class="tq-stat tq-gh" data-state="unread" title="Reading your PRs, review requests and replies from GitHub">${ICON.pr}<span class="spin"></span>Checking GitHub…</span>`;
    const busy = !!ib.refreshing || !!st.inflight.inbox;
    const tip = ['Your PRs, review requests and replies, as GitHub last answered' + (busy ? '; reading it again now' : ''),
      ib.rate && ib.rate.low ? `GitHub budget low: next fetch ${ib.rate.resetAt ? u.hhmm(ib.rate.resetAt) : 'later'}` : '', busy ? '' : 'Click: read GitHub again'].filter(Boolean).join('\n');
    return `<button class="tq-stat tq-gh" data-state="read" data-td="inbox-refresh" title="${h(tip)}"${busy ? ' disabled' : ''}>${ICON.pr}<b>GitHub</b>` +
      `<span class="tq-dim">${time(ib.fetchedAt, 'ago', 'Read')}</span>${busy ? '<span class="spin"></span>' : ICON.refresh}</button>`;
  }

  // openDevEnvPop shows the dev env's lock's popover under its chip: the lock now and the build on the
  // dev env, today's holds on a timeline, what they add up to, who waits, the Queue view and Release….
  function openDevEnvPop(anchor) {
    const el = openPop(anchor, '<div class="tq-devenvpop-body"></div>', `The ${envName()} lock`, 'tq-devenvpop', { center: true });
    st.pop.kind = 'devenv';
    st.pop.body = el.querySelector('.tq-devenvpop-body');
    render();
    const first = el.querySelector('button');
    if (first) first.focus();
  }

  // devEnvPopHTML is the lock popover's body (m: model's): the lock now, held or handed over; the build on
  // the dev env; today's holds; what they add up to, the holder's session and the hand-over's nudge, who
  // waits; Copy the nudge for a session Workbench could not tell, Release… (saying what it does as the
  // Queue view's confirm will: its holder's session gone, it leaves the queue) and the Queue view.
  function devEnvPopHTML(m) {
    const s = m.devEnv, l = s.lock, d = s.deployed, name = h(envName());
    const head = !l ? `<b>${name} is free</b>${s.freeSince ? `<span class="tq-dim">since ${h(u.hhmm(s.freeSince))}</span>` : ''}`
      : s.state === 'expired' ? `<b>${h(l.ticket)}'s hold ran out</b>${l.expires ? `<span class="tq-dim">${h(u.hhmm(l.expires))}</span>` : ''}`
        : `<b>${h(l.ticket)} ${s.hold === 'pending' ? 'was handed' : 'holds'} ${name}</b><span class="tq-dim">${h([l.since ? (s.hold === 'pending' ? 'at ' : 'since ') + u.hhmm(l.since) : '',
          l.expires ? 'until ' + u.hhmm(l.expires) : ''].filter(Boolean).join(', '))}</span>`;
    const key = (l && l.ticket) || ((s.next || s.queue[0] || {}).ticket) || '';
    const timeline = lockDay() ? devEnvTimeline(s, dayFrom(), m.now) : '<div class="tq-pop-sub">Today\'s holds show once the day is read</div>';
    const plan = l && m.data ? dashutil.revokePlan(m.data, l.ticket, s.gone ? 'none' : 'back').text : '';
    const nudge = s.nudge && s.nudge.copy ? '<button class="tbtn" data-td="devenv-nudge" title="Copy the nudge, to give its session yourself">Copy the nudge</button>' : '';
    return `<div class="tq-pop-head">${head}<span class="spacer"></span><button class="icon-btn" data-td="pop-close" title="Close (Esc)" aria-label="Close">${ICON.x}</button></div>` +
      (d ? `<div class="tq-pop-sub">${h(`${buildWords(d)} runs on it, deployed ${u.hhmm(d.at)}`)}</div>` : '') + timeline + devEnvFacts(s, m.now) +
      `<div class="tq-pop-acts">${nudge}${l ? `<button class="tbtn" data-td="devenv-release" data-key="${h(l.ticket)}" title="${h(`Take the lock from ${l.ticket}, once you confirm. ${plan}`.trim())}">Release…</button>` : ''}` +
      `<button class="tbtn" data-act="queue-show"${key ? ` data-key="${h(key)}"` : ''}>Open the Queue ›</button></div>`;
  }

  // devEnvTimeline draws today's holds of the dev env's lock (s: devEnvView's) on a track from the day's start
  // (from) to now: a bar each, one that ran out amber, a hand-over not taken up in time an amber
  // outline, one that ended while Workbench was not watching faint (it lasted at least that long),
  // its key inside when it is wide enough; the waits recorded as lines under the track; a tick every
  // LOCK_TICK.
  function devEnvTimeline(s, from, now) {
    const span = Math.max(1, now - from), x = t => Math.max(0, Math.min(100, ((t - from) / span) * 100)), at = t => x(t).toFixed(2) + '%';
    const ends = { expired: ', ran out while held', lapsed: ', handed over and not taken up in time', handover: ', then the next took it', revoked: ', released', held: ', held now' };
    const ended = e => (e.approx ? ', or later: it ended while Workbench was not watching' : ends[e.end] || '');
    const bars = s.holds.map(e => `<rect class="seg${e.end === 'expired' ? ' exp' : e.end === 'lapsed' ? ' lapsed' : ''}${e.approx ? ' approx' : ''}" x="${at(e.from)}" y="8" width="${Math.max(0.35, x(e.to) - x(e.from)).toFixed(2)}%" height="14" rx="2">` +
      `<title>${h(`${e.key} ${u.hhmm(e.from)}–${u.hhmm(e.to)} (${u.spanWords(e.to - e.from)})${ended(e)}`)}</title></rect>`).join('');
    const names = s.holds.filter(e => (e.to - e.from) / span > LOCK_LABEL_MIN).map(e => `<text class="seg-l" x="${((x(e.from) + x(e.to)) / 2).toFixed(2)}%" y="18.5" text-anchor="middle">${h(e.key)}</text>`).join('');
    const waits = s.waits.map(w => `<line class="wait" x1="${at(w.from)}" x2="${at(w.to)}" y1="26" y2="26"><title>${h(`${w.key} waited ${u.spanWords(w.to - w.from)}`)}</title></line>`).join('');
    const ticks = [];
    for (let t = from + LOCK_TICK; (t - from) / span < LOCK_TICK_LAST; t += LOCK_TICK) ticks.push(`<line class="tick" x1="${at(t)}" x2="${at(t)}" y1="24" y2="28"/><text x="${at(t)}" y="40" text-anchor="middle">${h(u.hhmm(t))}</text>`);
    return `<svg class="tq-plot tq-locks" height="44" role="img" aria-label="${h(`Who held the ${envName()} lock today: ${plural(s.holds.length, 'hold')}, ${u.spanWords(s.held)}`)}">` +
      `<rect class="track" x="0" y="8" width="100%" height="14" rx="3"/>${bars}${names}${waits}<line class="nowl" x1="100%" x2="100%" y1="4" y2="28"/>` +
      `<text x="0" y="40">${h(u.hhmm(from))}</text>${ticks.join('')}<text x="100%" y="40" text-anchor="end">now</text></svg>`;
  }

  // devEnvFacts are the holder's session and the hand-over now (while its waiter's wait wasn't running:
  // what became of the nudge), what today's holds add up to, the holds that ran out and the hand-overs
  // not taken up in time, and who took the lock after them, the waits recorded, and who waits now,
  // those passed over, keeping their place or not polling said so.
  function devEnvFacts(s, now) {
    const rows = [], l = s.lock;
    if (l && s.state !== 'expired' && s.session) {
      rows.push(['Session', s.gone ? `gone${s.session.since ? ' since ' + u.hhmm(s.session.since) : ''}: nothing but Release, or the lock running out, lets the others on`
        : `${s.session.name || 'its session'} ${s.session.text}${s.session.since ? ` · ${u.waitAge(s.session.since, now)}` : ''}`]);
    }
    if (l && s.idleGrant) {
      rows.push(['Handed over', [`while its wait wasn't running: its session has${l.expires ? ` until ${u.hhmm(l.expires)}` : ` ${(P.get().devEnv || {}).grantIdleMinutes} minutes`} to take it up`,
        ...(s.nudge ? s.nudge.lines.map(x => x.text) : [`Workbench is about to tell ${l.ticket}'s session that the lock is its own`])].join('\n')]);
    }
    if (lockDay()) rows.push(['Held today', s.holds.length ? `${u.spanWords(s.held)} in ${plural(s.holds.length, 'hold')}, by ${plural(s.tickets.length, 'ticket')}` : 'nobody held it today']);
    const ran = s.holds.filter(e => e.end === 'expired').map(e => {
      const next = s.holds.find(x => x.from >= e.to);
      return `${e.key} held it ${u.spanWords(e.to - e.from)} (${u.hhmm(e.from)}–${u.hhmm(e.to)}) until it expired${next ? `; ${next.key} took it at ${u.hhmm(next.from)}` : ''}`;
    });
    if (ran.length) rows.push(['Ran out', ran.join('\n')]);
    const lapsed = s.holds.filter(e => e.end === 'lapsed').map(e => {
      const next = s.holds.find(x => x.from >= e.to);
      return `${e.key} was handed it at ${u.hhmm(e.from)} and had not taken it up by ${u.hhmm(e.to)}${next ? `; ${next.key} took it at ${u.hhmm(next.from)}` : ''}`;
    });
    if (lapsed.length) rows.push(['Passed on', lapsed.join('\n')]);
    if (s.waits.length) rows.push(['Waited', s.waits.map(w => `${w.key} ${u.spanWords(w.to - w.from)}${w.end === 'waiting' ? ' so far' : ''}`).join(', ')]);
    rows.push(['Waiting', s.queue.length ? s.queue.map(w => `#${w.pos} ${w.ticket} · ${u.waitAge(w.since, now)}${w.words ? ` (${w.words})` : ''}`).join(', ') : 'nobody: the queue is empty']);
    if (list(s.parked).length) rows.push(['Parked', `${s.parked.map(w => `${w.ticket} since ${dashutil.clockAt(w.parked, now)}`).join(', ')}: apart from the line, no turn until you resume them`]);
    return `<dl class="tq-pop-facts">${rows.map(([k, v]) => `<dt>${h(k)}</dt><dd>${h(v)}</dd>`).join('')}</dl>`;
  }

  // ---- the band

  // paintBand paints the overseer's band by the briefing's state: the plan's progress, its next step
  // with its primary and why, then two more (briefed); the queue's next with Brief me (none yet);
  // the queue's next while the briefing is read (reading: nothing said of it yet); being written,
  // failed, or unreadable; hidden with the agent off. Until the board answers the plan is not
  // followed: no progress, and NEXT waits for it. The Ask box stays as it is.
  function paintBand(m) {
    const on = agentOn() && st.brief !== null;
    st.bandEl.classList.toggle('hidden', !on);
    if (!on) return;
    const b = st.brief && st.brief.briefing, title = `<span class="tq-band-title">${ICON.spark}Overseer</span>`;
    const split = (td, label, tip, primary = false) => `<span class="td-split"><button class="tbtn${primary ? ' primary' : ''}" data-td="${td}" title="${h(tip)}">${h(label)}</button>` +
      `<button class="tbtn td-split-menu${primary ? ' primary' : ''}" data-td="brief-menu" title="Agent, model and effort of the briefing" aria-label="Briefing options">${ICON.caret}</button></span>`;
    const quick = `<button class="td-quick" data-td="quick" data-q="${h(u.QUICK_ASKS[0])}">${h(u.QUICK_ASKS[0])}</button>`;
    let left = title, mid, acts, state;
    if (st.briefErr && !b) {
      state = 'error';
      mid = `<div class="tq-band-text err">Cannot read today's briefing: ${h(st.briefErr)}</div>`;
      acts = '<button class="tbtn" data-td="brief-reload">Try Again</button>';
    } else if (st.briefBusy || (b && b.status === 'running')) {
      state = 'running';
      mid = '<div class="tq-band-text"><span class="spin"></span>Briefing… in the Agent panel</div>';
      acts = b && b.conv ? '<button class="tbtn" data-td="brief-open">Open</button>' : '';
    } else if (st.brief === undefined) {
      state = 'reading';
      mid = nextLine(m, false) + '<div class="tq-why-line">Reading today\'s briefing…</div>';
      acts = quick;
    } else if (!b) {
      state = 'none';
      mid = nextLine(m, false) + '<div class="tq-why-line">No briefing today yet: the top of Who\'s waiting on me? until you ask for one</div>';
      acts = split('brief', 'Brief me', 'Brief me on today, in the Agent panel', true);
    } else if (b.status === 'failed') {
      state = 'failed';
      mid = `<div class="tq-band-text err">The briefing failed: ${h(oneLine(b.error) || 'no answer came')}</div>`;
      acts = quick + split('regen', 'Retry', 'Brief me again');
    } else {
      state = 'briefed';
      left += planButton(m.plan, b, !m.queue);
      mid = nextLine(m, true) + thenLine(m, b);
      acts = quick + split('regen', 'Regenerate', 'Write a new briefing; this one stays in the chat list');
    }
    st.bandEl.dataset.state = state;
    patch(st.bandL, left);
    patch(st.bandM, mid);
    patch(st.bandActs, acts);
  }

  // planButton is the plan's progress (todayutil.planView, b the briefing): a pip per step, done,
  // open or no longer open, and how many are done; its tooltip the briefing's run and spend, then
  // each step with its evidence. While the board loads (loading) the steps cannot be followed: no
  // pips or count, and the steps as written. It opens the briefing in the Agent panel.
  function planButton(plan, b, loading) {
    const at = b.finishedAt || b.startedAt, kept = obj(store.get(KEEP.autoBriefed, null)), auto = b.auto === true || (kept.day === day() && kept.conv && kept.conv === b.conv);
    const spend = obj(st.brief.spend);
    const run = [`${auto ? 'Auto-briefed' : 'Briefed'}${at ? ' ' + u.hhmm(at) : ''}`, wtutil.runLabel(b), +b.costUSD ? `$${(+b.costUSD).toFixed(2)}` : '', +b.durationMs ? `${Math.round(b.durationMs / 1000)} s` : ''];
    const steps = loading ? [...plan.steps.map(s => `${s.n}. ${s.text}`), ...(plan.total ? ['The steps are followed once the board answers'] : [])]
      : plan.steps.map(s => `${s.n}. ${s.state === 'done' ? '✓' : s.state === 'gone' ? '–' : '○'} ${s.state === 'open' ? s.text : s.why}`);
    const tip = [run.filter(Boolean).join(' · '), `Spend: $${(+spend.todayUSD || 0).toFixed(2)} today, $${(+spend.weekUSD || 0).toFixed(2)} in 7 days`, ...(steps.length ? ['', ...steps] : []),
      '', 'Click: the briefing in the Agent panel'].join('\n');
    const progress = plan.total && !loading ? `<span class="tq-pips" aria-hidden="true">${plan.steps.map(s => `<i class="${h(s.state)}"></i>`).join('')}</span><span><b>${plan.done} of ${plan.total}</b> done</span>`
      : '<span>The briefing</span>';
    return `<button class="tq-plan" data-td="brief-open" title="${h(tip)}">${progress}${at ? `<span class="tq-dim">· ${h(u.hhmm(at))} plan</span>` : ''}</button>`;
  }

  // unblocks reports whether a step's action is the turn carrying its ticket's check, which the band
  // says unblocks the ticket, with the ticket check's mark.
  const unblocks = a => a.kind === 'turn' && String(a.detail || '').startsWith(CHECK_RUNS);
  const stepMark = a => (unblocks(a) ? 'blocked' : a.kind);

  // nextLine is the band's NEXT: the step's mark, words and age, its primary, and its why (withWhy);
  // until the board answers, that it waits for it.
  function nextLine(m, withWhy) {
    const n = m.plan.next, calm = words => `<div class="tq-next"><span class="tq-k">Next</span><span class="tq-next-t tq-calm">${words}</span></div>`;
    if (!m.queue) return calm('Waiting for the board…');
    if (!n) return calm('Nothing waits on you');
    const a = n.action, kind = stepMark(a), prim = a.primary ? control(a.primary, 'tbtn sm td-primary', a.primary.label, primaryName(a, a.primary, a.name, m)) : '';
    return `<div class="tq-next"><span class="tq-k">Next</span><span class="tq-next-mark" data-kind="${h(kind)}" title="${h(markTip(kind))}">${MARK[kind] || ''}</span>` +
      `<span class="tq-next-t" title="${h(a.text)}">${h(n.label)}</span><span class="tq-age" data-tone="${h(a.tone || '')}">${time(a.since, 'wait', 'Waiting since')}</span>${prim}` +
      (withWhy && a.detail ? `<span class="tq-why" title="${h(a.detail)}">${h(a.detail)}</span>` : '') + '</div>';
  }

  // thenLine is the band's THEN: up to two more steps as chips doing their primary, a step the
  // briefing (b) did not have tagged new when it came up after it, else not in the plan; a step
  // without one opens Who's waiting on me? at it.
  function thenLine(m, b) {
    if (!m.queue) return '';
    const at = u.hhmm(b.finishedAt || b.startedAt), fresh = m.plan.source === 'briefing';
    const chips = m.plan.then.map(t => {
      const a = t.action, missed = fresh && t.missed, kind = stepMark(a);
      const tag = !missed ? '' : t.isNew ? `<span class="tq-new">new since ${h(at)}</span>` : '<span class="tq-new old">not in the plan</span>';
      const inner = `<span class="tq-then-mark" data-kind="${h(kind)}">${MARK[kind] || ''}</span><span class="tq-then-t">${h(t.label)}</span>${tag}`;
      const why = !missed ? '' : t.isNew ? `Not in the ${at} plan: it came up after the briefing` : `Not in the ${at} plan, though it waited from before it`;
      const tip = [a.text, a.detail, why, `Click: ${a.primary ? primaryName(a, a.primary, a.name, m) : 'its detail'}`].filter(Boolean).join('\n');
      return a.primary ? controlHTML(a.primary, 'tq-then', inner, tip) : `<button class="tq-then" data-td="wait-row" data-aid="${h(a.id)}" title="${h(tip)}">${inner}</button>`;
    }).join('');
    return chips ? `<div class="tq-thens"><span class="tq-k">Then</span>${chips}</div>` : '';
  }

  // ---- rows: the actions, the PR inbox and the tickets in progress of the sheets

  // A row of the sheets (.td-x) takes the keyboard (rowKey) and opens to show more (st.open, by its
  // data-id) when it has more (aria-expanded): a click on its body, Space or → open it, ← or Esc close
  // it, Enter does its primary. Its hover controls (.td-hover) show on hover and focus; the rest wait
  // hidden (.td-more) for its ⋯ (rowMenu), which runs them. Each control is an item of todayutil's:
  // {act} a board flow, {td} the page's, {href} a link. The wait rows of Who's waiting on me? (.tw-row)
  // take the same keys, but open its sheet at them.

  const MENU_BUTTON = `<button class="icon-btn" data-td="row-menu" title="More (Shift+F10)" aria-label="More actions">${ICON.more}</button>`;
  const NEW_DOT = '<span class="td-new" title="New since your last visit" aria-label="new">•</span>';
  const isOpen = id => st.open.has(id);
  const detailsOf = key => ({ act: 'details', label: 'Details', key });
  const showOf = key => ({ act: 'show', label: 'Show on board', key });
  const startOf = key => ({ act: 'start', label: 'Start session…', key });
  // listed is the task of today's list a suggestion became, null for none.
  const listed = id => (id && list(st.tasks && st.tasks.items).find(i => i && i.suggestion === id)) || null;

  // actName says what a control does, and to what when it acts on a session: 'Attach PROJ-12-9',
  // 'Details of PROJ-12-claude-6' (who names the session an act knows by its id), else its label.
  const actName = (item, who = '') => (SESSION_ACTS.has(item.act) ? `${item.label}${item.act === 'sdetails' ? ' of' : ''} ${item.name || who || item.key || ''}`.trim() : item.label);

  // controlHTML is a control for an item, inner its markup, with a tooltip and a label named for a
  // screen reader and the ⋯ menu when that says more; control writes text in it.
  function controlHTML(item, cls, inner, title = '', label = '') {
    const attrs = `${title ? ` title="${h(title)}"` : ''}${label ? ` aria-label="${h(label)}"` : ''}`;
    if (item.href) return `<a class="${cls}" href="${h(item.href)}" target="_blank" rel="noopener noreferrer"${attrs}>${inner}</a>`;
    return `<button class="${cls}" ${item.act ? `data-act="${h(item.act)}"` : `data-td="${h(item.td)}"`}${dataAttrs(item)}${attrs}>${inner}</button>`;
  }
  const control = (item, cls, text, label = '') => controlHTML(item, cls, h(text), '', label && label !== text ? label : '');

  // hoverActs are a row's hover controls (.td-hover): lead, then its primary named label, then ⋯.
  const hoverActs = (primary = null, label = '', lead = '') => `<span class="td-hover">${lead}${primary ? control(primary, 'tbtn td-primary', primary.label, label) : ''}${MENU_BUTTON}</span>`;
  // rightEnd is the right end of a row's first line (html: its age, tags and chips), its hover controls
  // (hover) showing just before it, over the end of its title or sentence.
  const rightEnd = (html, hover = '') => `<span class="td-right">${hover}${html}</span>`;

  // sig is what makes two controls one: what they run and on what.
  const sig = item => JSON.stringify(Object.entries(item).filter(([k]) => k !== 'label').sort());

  // moreActs are what a row's ⋯ lists after its primary, waiting hidden (.td-more): the items, each once
  // and never the primary again (a PR workspace only where the page has them), then + Today adding add
  // (addButton, as addKey).
  function moreActs(items, addKey, add, m, primary = null) {
    const seen = new Set(primary ? [sig(primary)] : []), out = [];
    for (const i of items) {
      if (!i || seen.has(sig(i)) || (i.td === 'pr-space' && !askSpaceOn())) continue;
      seen.add(sig(i));
      out.push(control(i, 'tbtn', i.label));
    }
    return `<div class="td-more" hidden>${out.join('')}${add ? addButton(addKey, add, m) : ''}</div>`;
  }

  // actionMore are what an action's ⋯ offers: its own acts named, its ticket's Details and Show on
  // board, and the act of agent (the agent at work on its ticket); Start session… for a key the board
  // lacks, once the board is read.
  function actionMore(a, agent) {
    const board = !!ticketOf(a.key), lacked = !board && !!a.key && a.key !== REVIEWS && !!dashData();
    return [...a.more.map(i => ({ ...i, label: actName(i, a.name) })), ...(board ? [detailsOf(a.key)] : []),
      ...(agent && agent.act ? [{ ...agent.act, label: actName(agent.act, agent.name) }] : []), ...(board ? [showOf(a.key)] : lacked ? [startOf(a.key)] : [])];
  }

  // sessionActs are what a key's live sessions offer (todayutil.sessionAct), a session once
  // (todayutil.dedupeSessions), each named by it.
  function sessionActs(key, m) {
    const t = ticketOf(key), all = t ? list(t.sessions) : list(m.data && m.data.sessions).filter(s => s && s.ticket === key);
    return u.dedupeSessions(all.filter(s => s && s.state !== 'exited')).map(s => {
      const act = u.sessionAct(s);
      return act && { ...act, label: actName(act, dashutil.sessionName(s) || String(s.id || '').slice(0, 8)) };
    }).filter(Boolean);
  }

  // moveAlong is + Today on a ticket's row: its gate, hand-off, next step or staleness suggestion, the
  // first of them there is, else 'Move KEY along'.
  const moveAlong = (key, m) => ({ text: `Move ${key} along`, ref: { ticket: key, pr: '' }, suggestion: ['gate:', 'handoff:', 'next:', 'stale:'].map(p => p + key).find(id => m.byId.has(id)) || '' });

  // labelHTML is a ticket's label on its row (x: a row of progressView or a block of prBoard): a key on
  // the board opens its details, a no-ticket item reading as its title; a key of yours the board lacks
  // offers Start session… once the board is read, someone else's is dim; then its title.
  function labelHTML(x, m) {
    const title = x.title ? `<span class="td-title" title="${h(x.title)}">${h(x.title)}</span>` : '';
    let html;
    switch (x.kind || 'ticket') {
      case 'ticket': html = (dashutil.isNoTicketKey(x.key) ? `<button class="td-key td-nt" data-act="details" data-key="${h(x.key)}" title="${h(x.key)}">${h(x.label)}</button>`
        : `<button class="td-key" data-act="details" data-key="${h(x.key)}">${h(x.key)}</button>`) + title; break;
      case 'off-board': html = `<span class="td-key">${h(x.key)}</span>${title}` +
        (m.data ? `<button class="td-link" data-act="start" data-key="${h(x.key)}" title="${h('Start a ticket session for ' + x.key)}">Start session…</button>` : ''); break;
      case 'others': html = `<span class="td-key td-dim">${h(x.key)}</span>${title}`; break;
      case 'author': html = `<span class="td-key">${h(x.label)}</span>`; break;
      case 'reviews': html = '<span class="td-key td-dim">Reviews for others</span>'; break;
      default: html = '<span class="td-key td-dim">No ticket</span>';
    }
    return `<span class="td-label">${html}</span>`;
  }

  const tagHTML = t => `<span class="td-tag"${t.tone && t.tone !== 'dim' ? ` data-tone="${h(t.tone)}"` : ''}${t.tip ? ` title="${h(t.tip)}"` : ''}>${h(t.text)}</span>`;

  // inStatusWords say that a ticket is in a status, by the status's label: 'in Research', 'in Review'
  // for In Review, 'In Research' at the head of a sentence (head).
  const inStatusWords = (label, head = false) => `${head ? 'In' : 'in'} ${label.replace(/^in\s+/i, '')}`;

  // laneChip is a ticket's lane and how long it has been in its status: ≈ rebuilt, ≥ since the journal
  // started recording; no age while that is unknown.
  function laneChip(x) {
    if (!x.lane) return '';
    const label = P.statusLabel(x.status), s = x.inStatus, at = s && (s.since || s.atLeast);
    const age = at ? time(at, 'wait', s.since ? `${inStatusWords(label, true)} since` : 'Recorded since') : '';
    return `<span class="td-lane" data-lane="${h(x.lane)}">${h(label)}${age ? ` ${s.since ? '' : '≥ '}${age}${s.approx ? ' ≈' : ''}` : ''}</span>`;
  }

  // flightChip is ↻ and how many actions of a ticket wait in flight, which opens its row to list them.
  const flightChip = x => (x.flight.length ? `<button class="td-flightchip" data-td="open" aria-expanded="${isOpen(x.id)}" title="${h(u.flightTip(x.flight))}">↻${x.flight.length}</button>` : '');

  // agentChip is the agent at work on a ticket (todayutil.actionQueue's agent): its state, '2 working'
  // while several work, and a button doing its act (Attach) when it has one.
  function agentChip(ag, cls, attrs = '') {
    const state = dashutil.stateLabel(ag.state), tip = `${ag.name} is ${state}${ag.detail && ag.detail !== state ? ` (${ag.detail})` : ''}`;
    const inner = `<span class="cb-dot" data-state="${h(ag.state)}"></span>${h(ag.n > 1 ? `${ag.n} working` : state)}`;
    if (!ag.act) return `<span class="${cls}"${attrs} title="${h(tip)}">${inner}</span>`;
    return `<button class="${cls}"${attrs} data-act="${h(ag.act.act)}"${dataAttrs(ag.act)} aria-label="${h(actName(ag.act, ag.name))}" title="${h(`${tip}: ${ag.act.label}`)}">${inner}</button>`;
  }

  // clock is a time as hh:mm on the day it is, else with its day: 'Mon Oct 19 21:52'.
  const clock = t => (Date.parse(t) >= dayFrom() ? u.hhmm(t) : u.stamp(t));

  // statusLine says since when a ticket (t, x its row) is in its status, when it was last active and
  // since when it is on the dev env, leaving out what is not known.
  function statusLine(x, t) {
    const label = P.statusLabel(x.status), s = x.inStatus, dep = obj(t && t.deploy), active = time(t && t.lastActivity, 'ago', 'Last active');
    return [s && s.since ? `${h(inStatusWords(label))} since ${h(clock(s.since))}${s.approx ? ' ≈' : ''}` : s && s.atLeast ? `${h(inStatusWords(label))} since ${h(clock(s.atLeast))} or earlier` : '',
      active ? `active ${active}` : '', dep.onDevEnv && envName() ? `on ${h(envName())}${dep.at ? ' since ' + h(clock(dep.at)) : ''}` : ''].filter(Boolean).join(SEP);
  }

  // expRow is a line an open ticket row shows under it (li.td-exp), name telling it from its others.
  const expRow = (id, name, html) => ({ id: `x:${id}:${name}`, html: `<li class="td-exp" data-id="${h(`x:${id}:${name}`)}">${html}</li>` });

  // byWords says who has an action in flight: 'while PROJ-12-1 works', 'while the ticket check runs
  // again'.
  const byWords = by => (by === CHECK_RUNS ? 'while the ticket check runs again' : `while ${by} works`);

  // flightRows are a ticket's actions waiting in flight (x: its In progress row), under a line per
  // agent or check they wait on.
  function flightRows(x, m) {
    return [...new Set(x.flight.map(a => a.by))].flatMap(by => [
      { id: `f:${x.key}:${by}`, html: `<li class="td-flight" data-id="${h(`f:${x.key}:${by}`)}">↻ ${h(byWords(by))}</li>` },
      ...x.flight.filter(a => a.by === by).map(a => actionRow(a, m, x.agent))]);
  }

  // partsHTML is a sentence whose refs of prs link to them, a PR's title and reasons the link's tooltip
  // (todayutil.verbParts).
  const partsHTML = (text, prs) => u.verbParts(text, prs).map(p => (p.pr ? prLink(p.pr.url, p.pr.ref, 'td-ref', p.pr.tip) : h(p.text))).join('');
  // sayHTML is an action's sentence: its sessions named short under its ticket, or in full where the
  // row names its key itself (keyed), without the key the text adds.
  const sayHTML = (a, keyed = false) => partsHTML(keyed ? (a.key && a.text.endsWith(` (${a.key})`) ? a.text.slice(0, -` (${a.key})`.length) : a.text) : a.verb, a.prs);

  // nameOf names a ticket as its rows do: its key, a no-ticket item's title (todayutil.ticketLabels).
  const nameOf = (key, m) => m.labels.get(key) || key;
  // whereOf names an action's key as a row says it: its ticket, No ticket or Reviews for others.
  const whereOf = (key, m) => (key === REVIEWS ? 'Reviews for others' : key ? nameOf(key, m) : 'No ticket');
  // keyTag is an action's key at its row's end: its ticket's Details when on the board.
  const keyTag = (key, m) => (key && key !== REVIEWS && ticketOf(key) ? `<button class="td-key td-dim td-where" data-act="details" data-key="${h(key)}" title="${h(`Details of ${key}`)}">${h(nameOf(key, m))}</button>`
    : `<span class="td-key td-dim td-where">${h(whereOf(key, m))}</span>`);

  // primaryName says what an action's primary does, and to what: 'Attach PROJ-12-1', 'Open api#175
  // on GitHub'; who is the session it acts on.
  function primaryName(a, item, who, m) {
    if (item.href) return `${/\/checks$/.test(item.href) ? 'Open the checks of' : 'Open'} ${a.prs.length ? a.prs[0].ref : 'it'} on GitHub`;
    if (item.act === 'details') return `Details of ${nameOf(item.key, m)}`;
    if (item.act === 'review') return `Review ${nameOf(a.key, m)}`;
    return actName(item, who);
  }

  // actionRow is an action waiting on you (todayutil.actionQueue's) on its row: its tier mark, its
  // sentence with its PRs linked, the new dot, ☑ once today's list holds it, where (its key and its
  // ticket's lane with the time in status), its tags (holds dev · 2 waiting, while no lock row says
  // so) and its age (toned while it is now); its details on the second line, with who has it in
  // flight (by), and open what it holds in full. Its primary shows on hover, and ⋯ lists the rest,
  // its ticket's Details, the act of agent (the agent at work on its ticket), Show on board and +
  // Today.
  function actionRow(a, m, agent = null, { where = false, by = false } = {}) {
    const id = 'a:' + a.id, open = isOpen(id), lines = a.lines.filter(l => l && l !== a.detail), task = listed(a.add.suggestion), g = m.groupOf.get(a.id);
    const age = `<span class="td-age"${a.state === 'now' && a.tone ? ` data-tone="${h(a.tone)}"` : ''}>${time(a.since, 'wait', 'Since')}</span>`;
    const place = where ? keyTag(a.key, m) + (g ? laneChip(g) : '') : a.state === 'quiet' ? tagHTML({ text: whereOf(a.key, m), tip: a.key === REVIEWS ? '' : a.key }) : '';
    const hover = hoverActs(a.primary, a.primary ? primaryName(a, a.primary, a.state === 'flight' ? a.by : a.name, m) : '');
    const line = `<span class="td-say" title="${h(a.text)}">${sayHTML(a, where)}</span>${a.isNew ? NEW_DOT : ''}${task ? `<span class="td-onlist" title="${h(`On today's list: ${task.text}`)}">☑</span>` : ''}` +
      rightEnd(place + list(a.tags).map(tagHTML).join('') + age, hover);
    const detail = [a.detail, by && a.by ? byWords(a.by) : ''].filter(Boolean).join(' · ');
    const sub = detail ? `<div class="td-sub td-dim${open ? ' td-wrap' : ''}" title="${h(detail)}">${h(detail)}</div>` : '';
    const exp = open && lines.length ? `<div class="td-exp">${lines.map(l => `<div>${partsHTML(l, a.prs)}</div>`).join('')}</div>` : '';
    return { id, html: `<li class="td-row td-x td-qrow" data-id="${h(id)}" data-kind="${h(a.kind)}" data-state="${h(a.state)}" tabindex="0"${lines.length || detail ? ` aria-expanded="${open}"` : ''}>` +
      `<span class="td-qmark" data-kind="${h(a.kind)}" title="${h(markTip(a.kind))}">${MARK[a.kind] || ''}</span><div class="td-main"><div class="td-line">${line}</div>${sub}${exp}</div>` +
      moreActs(actionMore(a, agent), id, a.add, m, a.primary) + '</li>' };
  }

  // ---- Who's waiting on me?

  // gridLines are the axis's rules (todayutil.waitView's axis) across a wait row's plot: the day's
  // start, midnight and yesterday noon, the last two optional.
  const gridLines = axis => axis.map(t => `<i class="tw-g ${h(t.kind)}${t.optional ? ' opt' : ''}" style="left:${pct(t.at)}"></i>`).join('');

  // axisHTML is the wait bars' axis: its rules named where they fall, and now at the end; unnamed
  // (bare) while the card waits for the board.
  const axisHTML = (w, bare = false) => `<span></span><span></span><span class="tw-ticks">${bare ? '' : w.axis.map(t => `<span class="tw-tick ${h(t.kind)}${t.optional ? ' opt' : ''}" style="left:${pct(t.at)}">${h(t.label)}</span>`).join('') +
    '<span class="tw-tick now">now</span>'}</span><span></span>`;

  // paintWaitCard paints Who's waiting on me? (todayutil.waitView): how many agents and people are
  // blocked on you and the longest wait (or how many wait for the dev env while its lock's row shows);
  // a bar per wait from when it began to now on a span of WAIT_SPAN, the most urgent first, the lock's
  // with its line of controls always (lockLine); the sessions at their turn as ticks on one row; then
  // whether reviews are asked of you, what waits with your agents or went quiet, and the PR steps What
  // can I wrap up? takes, which with the bars and the turns add up to the badge.
  function paintWaitCard(m) {
    const p = st.parts.waiting, w = m.wait, loading = !m.queue;
    patch(p.open, openText(loading ? 'All' : `All ${w.now}`));
    p.tw.classList.toggle('tq-hold', loading);
    if (loading) {
      patch(p.lead, lead(GHOST, 'Waiting for the board…'));
      patch(p.axis, axisHTML(w, true));
      patchList(p.rows, [0, 1, 2].map(i => ({ id: 'w:ghost' + i, html: `<li class="tw-row ghost" data-id="w:ghost${i}"><span></span><span class="tw-lab"></span><span class="tw-plot">${gridLines(w.axis)}</span><span></span></li>` })));
      patch(p.foot, '');
      return;
    }
    const devEnv = w.rows.find(r => r.action.kind === 'devenv'), focusable = [...w.rows.map(r => 'w:' + r.action.id), ...(w.more ? ['w:more'] : []), ...(w.turns.n ? ['w:turns'] : [])];
    const current = focusable.includes(st.waitAt) ? st.waitAt : focusable[0];
    const right = devEnv ? `<span class="tq-dim">${m.devEnv.waiting} waiting for ${h(envName())}</span>`
      : w.longest ? `<span class="tq-dim">longest </span><span class="tq-age-s" data-tone="${h(w.longest.tone || '')}">${time(w.longest.since, 'wait', 'Waiting since')}</span>` : '';
    patch(p.lead, w.blocked.length ? lead(w.blocked.length, 'blocked on you', right) : lead(okMark, w.turns.n ? 'Nobody is blocked on you' : 'Nobody is waiting on you'));
    patch(p.axis, w.rows.length || w.turns.n ? axisHTML(w) : '');
    const rows = [...w.rows.flatMap(r => waitRows(r, m, current)), ...(w.more ? [moreRow(w, m, current)] : [])];
    if (w.turns.n) rows.push(...(w.rows.length ? [{ id: 'w:sep', html: '<li class="tw-sep" data-id="w:sep" aria-hidden="true"></li>' }] : []), turnsRow(w, m, current));
    if (!w.blocked.length && !w.turns.n) rows.push({ id: 'w:clear', html: `<li class="tq-clear" data-id="w:clear">${h(`${plural(m.agents ? m.agents.working.length : 0, 'agent')} working · no session at your turn`)}</li>` });
    patchList(p.rows, rows);
    patch(p.foot, waitFoot(w));
  }

  // waitRows are a blocked action's rows (r: waitView's): its mark, who waits, its tags (holds dev · 2
  // waiting, where no lock row says so) and for what (its primary and ⋯ in their place on hover or
  // focus), its bar from when it began to now (cut with a notch past the span; red once escalated, and
  // for the dev env's lock), its age; the lock's line under it.
  function waitRows(r, m, current) {
    const a = r.action, id = 'w:' + a.id, g = m.groupOf.get(a.id), primary = a.primary, named = primary ? primaryName(a, primary, a.name, m) : '';
    const tip = [a.text, a.detail, ...list(a.tags).map(x => x.tip || x.text), a.since ? `Waiting since ${u.stamp(a.since)}` : '', `Enter: ${named || 'its detail'}`].filter(Boolean).join('\n');
    const hover = `<span class="tw-hover">${primary ? control(primary, 'tbtn sm td-primary', primary.label, named) : ''}${MENU_BUTTON}</span>`;
    const bar = `<span class="tw-bar${r.cut ? ' cut' : ''}${r.tone === 'bad' || a.kind === 'devenv' ? ' bad' : ''}" style="left:${pct(r.from)}"></span>`;
    const rows = [{ id, html: `<li class="tw-row${a.kind === 'devenv' ? ' urgent' : ''}" data-id="${h(id)}" data-at="${h(a.id)}" data-kind="${h(a.kind)}" tabindex="${id === current ? 0 : -1}" title="${h(tip)}">` +
      `<span class="tw-mark" data-kind="${h(a.kind)}" title="${h(markTip(a.kind))}">${MARK[a.kind] || ''}</span><span class="tw-lab"><b>${h(r.who)}</b>${list(a.tags).map(tagHTML).join('')}<span class="tw-what">${h(r.what)}</span>${hover}</span>` +
      `<span class="tw-plot">${gridLines(m.wait.axis)}${bar}</span><span class="tw-age" data-tone="${h(r.tone)}">${time(a.since, 'wait', 'Waiting since')}</span>` +
      moreActs(actionMore(a, g && g.agent), id, a.add, m, primary) + '</li>' }];
    if (a.kind === 'devenv') rows.push(lockLine(a, m));
    return rows;
  }

  // lockLine is the line under the dev env's lock's wait row: its primary (Attach its holder's session;
  // Release… once that session is gone, which the Queue view's confirm then takes out of the queue;
  // Copy the nudge for a session Workbench could not tell), Release… unless that is it, and who the
  // lock goes to next (one passed over never), why its wait isn't running too, and since when.
  function lockLine(a, m) {
    const next = m.devEnv.next, release = a.more.find(i => i.td === 'devenv-release'), id = 'w:lock:' + a.id;
    const why = { gone: `${a.key}'s session is gone`, untold: `Workbench could not tell ${a.key}'s session` }[a.why];
    const primary = a.primary ? control(a.primary, 'tbtn sm td-primary', actName(a.primary, a.name), a.primary.td === 'devenv-release' ? `Release ${a.key}'s ${envName()} lock…` : '') : '';
    const says = next ? `${why ? why + ' · ' : ''}${next.ticket} waits for the lock${next.words ? ` (${next.words})` : ''}` : '';
    return { id, html: `<li class="tw-urgent" data-id="${h(id)}">${primary}${release ? control(release, 'tbtn sm', release.label, `Release ${a.key}'s ${envName()} lock…`) : ''}` +
      `${next ? `<span class="tq-dim" title="${h(says)}">${h(says)} · ${time(next.since, 'wait', 'Waiting since')}</span>` : ''}</li>` };
  }

  // moreRow is the last wait row when more are blocked than the card shows: how many, the oldest of
  // them; it opens the sheet.
  function moreRow(w, m, current) {
    const rest = w.blocked.slice(w.rows.length), oldest = rest.slice().sort((x, y) => (ms(x.since) || Infinity) - (ms(y.since) || Infinity))[0];
    return { id: 'w:more', html: `<li class="tw-row more" data-id="w:more" data-at="" tabindex="${current === 'w:more' ? 0 : -1}" title="${h(rest.map(a => a.text).join('\n'))}">` +
      `<span class="tw-mark">${MARK.waiting}</span><span class="tw-lab"><b>+${w.more} more blocked</b>${oldest ? `<span class="tw-what">oldest ${h(u.waitAge(oldest.since, m.now))}</span>` : ''}</span>` +
      `<span class="tw-plot">${gridLines(w.axis)}</span><span></span></li>` };
  }

  // turnsRow is the sessions at their turn on one row: how many and their tickets, a tick each at when
  // its turn ended, the oldest's age; it opens the sheet at them.
  function turnsRow(w, m, current) {
    const t = w.turns, ticks = t.ticks.map(k => `<span class="tw-tick-m" style="left:${pct(k.at)}" title="${h(`${k.action.name} · its turn since ${u.stamp(k.action.since)}`)}"></span>`).join('');
    const tip = ['Sessions whose turn ended: reply, or let them be', ...t.ticks.map(k => `${k.action.name} · ${u.waitAge(k.action.since, m.now)}`)].join('\n');
    const keys = t.keys.slice(0, TURN_KEYS).join(' · ') + (t.keys.length > TURN_KEYS ? ' …' : '');
    return { id: 'w:turns', html: `<li class="tw-row turns" data-id="w:turns" data-at="turns" tabindex="${current === 'w:turns' ? 0 : -1}" title="${h(tip)}"><span class="tw-mark">${dot('turn')}</span>` +
      `<span class="tw-lab"><b>${t.n} at their turn</b><span class="tw-what">${h(keys)}</span></span><span class="tw-plot">${gridLines(w.axis)}${ticks}</span>` +
      `<span class="tw-age" data-tone="${h(t.tone)}">${time(t.oldest, 'wait', 'The oldest since')}</span></li>` };
  }

  // reviewWords say whether reviews are asked of you and replies wait for a re-review, even when no;
  // short, as the sheet's head line says it.
  function reviewWords(w, short = false) {
    if (st.inboxOff) return 'GitHub is off here: reviews are not read';
    if (!w.reviews.read) return st.inboxErr ? `GitHub could not be read: ${st.inboxErr}` : 'Reading GitHub…';
    const { asked, replied } = w.reviews;
    if (short) return asked || replied ? `${plural(asked, 'review')} asked, ${plural(replied, 'reply', 'replies')} to re-review` : 'no reviews asked, no replies to re-review';
    return asked || replied ? `${plural(asked, 'review')} asked of you · ${plural(replied, 'reply', 'replies')} to re-review` : 'No reviews asked of you · no replies to re-review';
  }

  // waitFoot is the waiting card's footer: the reviews, then what waits with your agents, what went
  // quiet (which opens its fold in the sheet) and the PR steps (which takes you to What can I wrap
  // up?), each when there is any.
  function waitFoot(w) {
    const parts = [w.flight.length ? `<span title="${h(u.flightTip(w.flight))}">${ICON.flight} ${w.flight.length} with your agents</span>` : '',
      w.quiet.length ? `<button class="tq-link tq-quiet" data-td="card-open" data-q="waiting" data-at="gone-quiet" title="${h(u.quietNames(w.quiet))}">${w.quiet.length} gone quiet</button>` : '',
      w.upkeep.length ? `<button class="tq-link" data-td="focus-card" data-q="wrap" title="${h(w.upkeep.map(a => a.text).join('\n'))}">${plural(w.upkeep.length, 'PR step')} in wrap up</button>` : ''].filter(Boolean);
    return `<div class="tq-foot-l">${ICON.eye}<span>${h(reviewWords(w))}</span></div>` + (parts.length ? `<div class="tq-foot-l">${parts.join(SEP)}</div>` : '');
  }

  // ---- What can I wrap up?

  const rungName = rung => (rung === 0 ? 'Ready' : rung === 'reviewers' ? '<span class="tq-wide">With reviewers</span><span class="tq-narrow">Reviewers</span>' : rung === 3 ? '3+ steps' : plural(rung, 'step'));
  const rungPips = rung => (rung === 0 ? `<span class="tq-pips2 ok">${ICON.check}</span>` : rung === 'reviewers' ? '<span class="tq-pips2"><i class="dash"></i></span>' : `<span class="tq-pips2">${'<i></i>'.repeat(rung)}</span>`);
  const rungHTML = (cls, pips, name, chips) => `<div class="tq-rung${cls}"><span class="tq-rl">${pips}${name}</span><span class="tq-chips">${chips}</span></div>`;

  // prChip is one of your PRs on its rung: its ref and the steps it has left, opening it on GitHub.
  const prChip = (p, ready) => `<a class="tq-chip${ready ? ' ok' : ''}${p.r.draft ? ' draft' : ''}" href="${h(p.url)}" target="_blank" rel="noopener noreferrer" title="${h([p.r.title, u.reasonText(p.r)].filter(Boolean).join('\n'))}">` +
    `${h(p.ref)}${p.steps.length ? `<span class="st">${p.steps.map(s => STEP_ICON[s]).join('')}</span>` : ''}</a>`;

  // ladderHTML is your open PRs on their rungs (todayutil.wrapUp): Ready always, the others with PRs.
  function ladderHTML(w) {
    return w.rungs.filter(r => r.rung === 0 || r.prs.length).map(r => rungHTML(r.rung === 0 ? ' ready' : '', rungPips(r.rung), rungName(r.rung),
      r.prs.length ? r.prs.map(p => prChip(p, r.rung === 0)).join('') : '<span class="tq-none">nothing ready yet</span>')).join('');
  }

  // closeOutRung is the merged work to close out (closeOut: wrapUp's): Clean Up… for a ticket merged and
  // waiting for release, its details without a ticket tool to clean it up (its act); Details for a
  // parked one Jira disagrees on.
  function closeOutRung(items) {
    if (!items.length) return '';
    const chipOf = c => (c.kind === 'mismatch'
      ? `<button class="tq-chip co mis" data-act="details" data-key="${h(c.key)}" title="${h(c.tip)}"><span class="tq-bang">!</span>${h(c.key)}${c.jira ? `<span class="tq-dim tq-wide"> · Jira ${h(jiraWords(c.jira))}</span>` : ''}</button>`
      : `<button class="tq-chip co" data-act="${h(c.act)}" data-key="${h(c.key)}" title="${h(`${c.label === c.key ? c.key : `${c.key} · ${c.label}`}\n${c.tip}\nClick: ${c.act === 'clean' ? 'Clean Up…' : 'Details'}`)}">${h(clip(c.label, CLOSE_LABEL))}</button>`);
    return rungHTML(' co', `<span class="tq-pips2 co">${ICON.merge}</span>`, 'Close out', items.map(chipOf).join(''));
  }

  // boardPRs are the open PRs of the tickets in progress as the board knows them, with their CI.
  const boardPRs = data => list(data && data.tickets).filter(t => t && u.ACTIVE_LANES.includes(dashutil.laneOf(t.status))).flatMap(t => list(t.repos)
    .filter(r => r && r.pr && u.isPR(r.pr.url) && !/^(merged|closed)$/i.test(String(r.pr.state || ''))).map(r => ({ url: r.pr.url, ref: u.prShort(r.pr.url), ci: String(r.pr.ci || '').toLowerCase(), title: String(t.title || '') })));

  // boardLadder is What can I wrap up? before GitHub answers: the board's PRs by their CI.
  function boardLadder(prs) {
    const rung = (name, pips, keep, ready = false) => { const xs = prs.filter(keep); return xs.length ? rungHTML(ready ? ' ready' : '', pips, name, xs.map(x => `<a class="tq-chip" href="${h(x.url)}" target="_blank" rel="noopener noreferrer" title="${h(x.title)}">${h(x.ref)}</a>`).join('')) : ''; };
    return rung('CI green', rungPips(0), x => x.ci === 'green', true) + rung('CI red', rungPips(1), x => x.ci === 'red') + rung('CI unknown', rungPips('reviewers'), x => x.ci !== 'green' && x.ci !== 'red');
  }

  // moveItem is a move up the ladder (wrapUp's moves): ✓ merging, or a ring with its steps, what it
  // does to which PRs, the age of the oldest; it opens the sheet at its PRs.
  function moveItem(mv) {
    const id = 'mv:' + mv.prs.map(p => p.url).join(' '), n = mv.steps.length;
    const tip = mv.prs.map(p => `${p.ref}: ${u.reasonText(p.r) || 'ready to merge'}`).join('\n');
    return { id, html: `<li class="tq-item tq-move" data-id="${h(id)}"><span class="tq-mark${n ? '' : ' k-merge'}">${n ? `<span class="tq-stepn">${n}</span>` : ICON.check}</span>` +
      `<button class="tq-say" data-td="card-open" data-q="wrap" data-at="${h(mv.prs[0].url)}" title="${h(tip)}">${h(mv.text)}${mv.then ? `<span class="tq-dim"> · ${h(mv.then)}</span>` : ''}</button>` +
      `<span class="tq-age">${mv.ageWhat === 'ready' ? 'ready ' : ''}${h(mv.age)}</span></li>` };
  }

  // paintWrapCard paints What can I wrap up? (todayutil.wrapUp): how many PRs are ready and one step
  // away; the ladder and the Close out rung; the cheapest moves; how many are open, approved but
  // blocked, and drafts. Before GitHub answers the board's CI stands in; GitHub off, the board's
  // close-out alone; a failing inbox dims the last read under why.
  function paintWrapCard(m) {
    const p = st.parts.wrap, w = m.wrap, ib = st.inbox;
    if (!m.data) {
      patch(p.open, openText('All'));
      patch(p.lead, lead(GHOST, 'Waiting for the board…'));
      [p.viz, p.pre, p.foot].forEach(n => patch(n, ''));
      patchList(p.items, []);
      return;
    }
    if (st.inboxOff || (!ib && st.inboxErr)) {
      patch(p.open, openText('All'));
      patch(p.lead, lead(GHOST, st.inboxOff ? githubOff() : `<span class="tq-err">Cannot read the inbox: ${h(st.inboxErr)}</span>`));
      patch(p.viz, closeOutRung(w.closeOut) ? `<div class="tq-ladder">${closeOutRung(w.closeOut)}</div>` : '');
      patch(p.pre, st.inboxOff ? (P.feature('github') ? '<div class="tq-note">The ladder needs GitHub\'s reviews and threads; the board\'s PRs and CI are on the Board</div>' : '')
        : '<div class="tq-note"><button class="tbtn" data-td="inbox-retry">Retry</button></div>');
      patchList(p.items, []);
      patch(p.foot, '');
      return;
    }
    if (!u.inboxAnswered(ib)) {
      const prs = boardPRs(m.data);
      patch(p.open, openText('All'));
      patch(p.lead, lead(prs.length, 'open PRs · CI from the board', '<span class="tq-dim"><span class="spin"></span>Reading GitHub…</span>'));
      patch(p.viz, `<div class="tq-ladder">${boardLadder(prs)}${closeOutRung(w.closeOut)}</div>`);
      patch(p.pre, '<div class="tq-note">Approvals, threads and rebases show once GitHub answers</div>');
      patchList(p.items, []);
      patch(p.foot, '');
      return;
    }
    patch(p.open, openText(`All ${w.open}`));
    patch(p.lead, w.open ? lead(w.ready, 'ready to merge', w.oneStep ? `<span class="tq-dim">${w.oneStep} more one step away</span>` : '') : lead(okMark, 'Nothing to wrap up'));
    patch(p.viz, (st.inboxErr ? `<div class="tq-note tq-err tq-above">Cannot read the inbox: ${h(st.inboxErr)} <button class="tbtn" data-td="inbox-retry">Retry</button></div>` : '') +
      `<div class="tq-ladder${st.inboxErr ? ' tq-stale' : ''}">${w.open ? ladderHTML(w) : ''}${closeOutRung(w.closeOut)}</div>`);
    patch(p.pre, '');
    patchList(p.items, w.moves.slice(0, CARD_MOVES).map(moveItem));
    patch(p.foot, w.open ? [plural(w.open, 'open PR'), w.approvedBlocked ? `${w.approvedBlocked} approved but blocked` : '', w.drafts ? plural(w.drafts, 'draft') : ''].filter(Boolean).map(x => `<span>${h(x)}</span>`).join(SEP) : '');
  }

  // ---- today's list

  function dueChip(t, editable) {
    const d = u.dueInfo(t.due, { day: taskDay() || '', now: Date.now() });
    if (!d) return editable ? `<button class="td-due-add" data-td="due" title="Set a deadline" aria-label="Set a deadline">${ICON.calendar}<span>due</span></button>` : '';
    const tone = d.tone === 'dim' ? '' : d.tone;
    return editable ? `<button class="dash-chip td-due${tone ? ' ' + tone : ''}" data-td="due" title="${h(d.tip + ' (click to change)')}"><span class="dc-text">${h(d.text)}</span></button>` : chip(d.text, tone, d.tip);
  }

  function workLine(t) {
    const w = obj(t.work);
    if (!w.kind) return '';
    if (w.kind === 'code') {
      const tk = w.key ? ticketOf(w.key) : null;
      const status = tk ? P.statusLabel(tk.status) : 'starting';
      return `<span class="td-work">Code · ${h(w.key || 'a no-ticket item')} · ${h(status)} · <button class="td-link" data-td="work-open">Open</button></span>`;
    }
    const name = String(w.path || '').slice(String(w.path || '').lastIndexOf('/') + 1);
    return `<span class="td-work">working in ${h(name || 'its task space')} · <button class="td-link" data-td="work-open">Open</button></span>`;
  }

  function resourcesPanel(t, editable) {
    const res = list(t.resources);
    const rows = res.map(r => {
      const title = u.resourceTitle(r), del = editable ? `<button class="icon-btn td-res-del" data-td="res-del" data-rid="${h(r.id)}" title="Remove ${h(title)}" aria-label="Remove ${h(title)}">${ICON.x}</button>` : '';
      let main;
      if (r.kind === 'link') main = isHTTP(r.url) ? `<a href="${h(r.url)}" target="_blank" rel="noopener noreferrer" title="${h(r.url)}">${h(title)}</a>` : `<span>${h(title)}</span>`;
      else if (r.kind === 'file') {
        const f = obj(r.file);
        main = `<a href="/api/today/tasks/files/${encodeURIComponent(t.id)}/${encodeURIComponent(r.id)}" download="${h(f.name || title)}" title="Download ${h(f.name || title)}">${h(title)}</a><span class="td-dim">${f.size ? h(u.fileSize(+f.size)) : ''}</span>`;
      } else main = `<details class="td-note"><summary>${h(title)}</summary><div class="td-note-text">${CB.attach ? CB.attach.textHTML(r.text || '') : h(r.text || '')}</div></details>`;
      return `<li class="td-res-row" data-rid="${h(r.id)}"><span class="td-res-ic">${RESOURCE_ICON[r.kind] || ICON.file}</span>${main}${del}</li>`;
    }).join('');
    const busy = st.uploading.get(t.id);
    const add = editable ? `<div class="td-res-add"><button class="tbtn" data-td="res-add-link">Add link</button><button class="tbtn" data-td="res-add-note">Add note</button>` +
      `<button class="tbtn" data-td="res-add-file">Add file…</button><span class="td-dim">or drop files on the task</span></div>` : '';
    return `<div class="td-res">${rows ? `<ul>${rows}</ul>` : '<div class="td-dim">No links, notes or files yet</div>'}${busy ? `<div class="td-dim"><span class="spin"></span>Uploading ${plural(busy, 'file')}…</div>` : ''}${add}</div>`;
  }

  // carriedChip says that a task carried over from an earlier day's list: from its weekday, amber once
  // it carried over three times.
  const carriedChip = t => (+t.carried ? `<span class="dash-chip${+t.carried >= 3 ? ' warn' : ''}" title="${h(`Carried over ${plural(+t.carried, 'time')}${t.carriedFrom ? '; planned first on ' + t.carriedFrom : ''}`)}">` +
    `<span class="dc-text">from ${h(u.weekdayOf(t.carriedFrom || taskDay() || ''))}</span></span>` : '');

  // editingIn is the edit bar of a task being edited in a part of the page (sec), '' elsewhere.
  const editingIn = (t, sec) => (st.editing && st.editing.id === t.id && st.editing.sec === sec ? st.editing.html : '');

  // taskRow is a task in the list's sheet (sec): every control, its resources open, its edit bar.
  function taskRow(t, m, sec) {
    const editing = editingIn(t, sec);
    if (editing) return { id: t.id, html: editing };
    const editable = canEdit(), ref = obj(t.ref), res = list(t.resources);
    const refs = [u.isPR(ref.pr) ? prLink(ref.pr, u.prShort(ref.pr)) : '',
      ref.ticket ? (ticketOf(ref.ticket) ? `<button class="td-ref" data-act="details" data-key="${h(ref.ticket)}" title="Show ${h(ref.ticket)} on the board">${h(ref.ticket)}</button>` : `<span class="td-ref" title="Not on the board">${h(ref.ticket)}</span>`) : ''].filter(Boolean);
    if (t.done) {
      return { id: t.id, html: `<li class="td-row td-task done" data-id="${h(t.id)}" tabindex="0" aria-label="${h('Done: ' + t.text)}">` +
        `<button class="td-check on" data-td="check" role="checkbox" aria-checked="true" aria-label="${h('Not done: ' + t.text)}" title="Mark not done (Space)"${editable ? '' : ' disabled'}></button>` +
        `<div class="td-main"><div class="td-line"><span class="td-text">${h(t.text)}</span>${refs.join('')}<span class="spacer"></span><span class="td-dim">${t.doneAt ? h(u.hhmm(t.doneAt)) : ''}</span></div></div>` +
        (editable ? `<div class="td-acts td-icons"><button class="icon-btn" data-td="delete" title="Delete (Del)" aria-label="${h('Delete: ' + t.text)}">${ICON.trash}</button></div>` : '') + '</li>' };
    }
    const tidy = st.tidied.get(t.id);
    const carried = +t.carried || 0;
    const sub = [...refs,
      t.carriedFrom ? `<span class="td-dim" title="${h('Planned first on ' + t.carriedFrom)}">from ${h(u.weekdayOf(t.carriedFrom))}</span>` : '',
      u.looksDone(t, m.all) ? '<span class="td-hint" title="The suggestion it came from no longer applies">looks done — check it?</span>' : '',
      st.tidying.has(t.id) ? '<span class="td-tidy" title="The task agent is tidying what you typed"><span class="spin"></span>tidying…</span>'
        : tidy ? `<span class="td-tidy"${tidy.note ? ` title="${h(tidy.note)}"` : ''}>✨ ${h(tidy.label)} · <button class="td-link" data-td="undo-tidy">Undo</button></span>` : '',
      workLine(t)].filter(Boolean);
    const open = st.expanded.has(t.id);
    const clipBtn = res.length || open || editable ? `<button class="td-clip${open ? ' on' : ''}${res.length ? '' : ' empty'}" data-td="res" aria-expanded="${open}" title="${h(res.length ? plural(res.length, 'link, note or file', 'links, notes and files') : 'Add links, notes and files')}" aria-label="${h(plural(res.length, 'resource'))}">${ICON.clip}<span>${res.length || ''}</span></button>` : '';
    const workTitle = t.work ? 'Open its work' : 'Work on this: a session or a task space';
    const icons = editable ? `<div class="td-acts td-icons">` +
      `<button class="icon-btn" data-td="work" title="${workTitle}" aria-label="${h(workTitle + ': ' + t.text)}">${ICON.play}</button>` +
      `<button class="icon-btn" data-td="edit" title="Edit (Enter)" aria-label="${h('Edit: ' + t.text)}">${ICON.edit}</button>` +
      `<button class="icon-btn" data-td="delete" title="Delete (Del)" aria-label="${h('Delete: ' + t.text)}">${ICON.trash}</button>` +
      `<button class="icon-btn" data-td="menu" title="More (Shift+F10)" aria-label="${h('More for: ' + t.text)}">${ICON.more}</button></div>` : '';
    const html = `<li class="td-row td-task${st.uploading.get(t.id) ? ' busy' : ''}" data-id="${h(t.id)}" tabindex="0" aria-label="${h(t.text)}">` +
      `<button class="td-check" data-td="check" role="checkbox" aria-checked="false" aria-label="${h('Done: ' + t.text)}" title="Mark done (Space)"${editable ? '' : ' disabled'}></button>` +
      `<div class="td-main"><div class="td-line"><span class="td-text">${h(t.text)}</span>${dueChip(t, editable)}${clipBtn}` +
      (carried ? `<span class="dash-chip${carried >= 3 ? ' warn' : ''}" title="${h(`Carried over ${plural(carried, 'time')}`)}"><span class="dc-text">carried ${carried}×</span></span>` : '') +
      (carried >= 3 && editable ? `<button class="tbtn td-drop" data-td="drop" title="Delete it: it keeps carrying over">Drop</button>` : '') +
      `</div>${sub.length ? `<div class="td-sub">${sub.join(SEP)}</div>` : ''}${open ? resourcesPanel(t, editable) : ''}</div>${icons}</li>`;
    return { id: t.id, html };
  }

  // cardTaskRow is a task on the list's card: its checkbox, its words on one line, its deadline and
  // the day it carried over from, the time it was done; Work on this and ⋯ on hover. Its keys are the
  // sheet's.
  function cardTaskRow(t) {
    const editing = editingIn(t, 'list');
    if (editing) return { id: t.id, html: editing };
    const editable = canEdit(), d = t.done ? null : u.dueInfo(t.due, { day: taskDay() || '', now: Date.now() });
    const check = `<button class="td-check${t.done ? ' on' : ''}" data-td="check" role="checkbox" aria-checked="${!!t.done}" aria-label="${h(`${t.done ? 'Not done' : 'Done'}: ${t.text}`)}" title="${t.done ? 'Mark not done' : 'Mark done'} (Space)"${editable ? '' : ' disabled'}></button>`;
    const right = t.done ? `<span class="tq-age">${t.doneAt ? h(u.hhmm(t.doneAt)) : ''}</span>` : (d ? dueChip(t, editable) : '') + carriedChip(t);
    const workTitle = t.work ? 'Open its work' : 'Work on this: a session or a task space';
    const icons = editable && !t.done ? `<span class="td-acts td-icons"><button class="icon-btn" data-td="work" title="${workTitle}" aria-label="${h(workTitle + ': ' + t.text)}">${ICON.play}</button>` +
      `<button class="icon-btn" data-td="menu" title="More (Shift+F10)" aria-label="${h('More for: ' + t.text)}">${ICON.more}</button></span>` : '';
    return { id: t.id, html: `<li class="td-row td-task tq-task${t.done ? ' done' : ''}" data-id="${h(t.id)}" tabindex="0" aria-label="${h((t.done ? 'Done: ' : '') + t.text)}">${check}` +
      `<span class="tq-task-t" title="${h(t.text)}">${h(t.text)}</span><span class="tq-task-r">${icons}${right}</span></li>` };
  }

  function seedCard(m) {
    const picks = u.seedPicks(m.open);
    if (!picks.length) return '';
    const on = picks.filter(s => !st.seedOff.has(s.id));
    return `<div class="td-seed"><div class="td-seed-title">Start today's list</div><ul>${picks.map(s => `<li><label><input type="checkbox" data-td="seed-pick" data-sid2="${h(s.id)}"${st.seedOff.has(s.id) ? '' : ' checked'}><span>${h(s.text)}</span></label></li>`).join('')}</ul>` +
      `<div class="td-row-btns"><button class="tbtn primary" data-td="seed-add"${on.length ? '' : ' disabled'}>Add ${on.length}</button><button class="tbtn" data-td="seed-skip">Not now</button></div></div>`;
  }

  function suggestionsBlock(m) {
    if (!m.open.length && !u.hiddenSuggestions(m.all, st.tasks).length) return '';
    const fold = folded('suggestions'), hidden = u.hiddenSuggestions(m.all, st.tasks);
    const rows = m.open.map(s => `<li class="td-sugg"><span class="td-sugg-text" title="${h(s.text)}">${h(s.text)}</span><button class="icon-btn" data-td="sugg-add" data-sid2="${h(s.id)}" title="Add to today's list" aria-label="${h('Add: ' + s.text)}">+</button>` +
      `<button class="icon-btn" data-td="sugg-hide" data-sid2="${h(s.id)}" title="Dismiss for today" aria-label="${h('Dismiss: ' + s.text)}">${ICON.x}</button></li>`).join('');
    const dis = hidden.length ? `<button class="td-fold" data-td="fold" data-fold="dismissed" aria-expanded="${!folded('dismissed')}">${folded('dismissed') ? ICON.chev : ICON.caret}dismissed (${hidden.length})</button>` +
      (folded('dismissed') ? '' : `<ul>${hidden.map(s => `<li class="td-sugg td-dim"><span class="td-sugg-text">${h(s.text)}</span><button class="tbtn" data-td="sugg-unhide" data-sid2="${h(s.id)}">Restore</button></li>`).join('')}</ul>`) : '';
    return `<div class="td-suggs"><h3 class="tq-sh"><button class="td-fold" data-td="fold" data-fold="suggestions" aria-expanded="${!fold}">${fold ? ICON.chev : ICON.caret}Suggestions</button> <span class="tq-n">${m.open.length}</span>` +
      '<span class="tq-snote">from your PRs, hand-offs, gates and next steps</span></h3>' + (fold ? '' : `<ul>${rows}</ul>${dis}`) + '</div>';
  }

  // listNotes are what today's list says before its tasks: off here, failing, loading, read-only, the
  // seeding card of a new day (seed), and that it is empty.
  function listNotes(m, seed) {
    const tl = st.tasks, items = list(tl && tl.items);
    if (st.tasksOff) return '<div class="td-empty">Today\'s list needs the terminals, which are off here</div>';
    if (st.tasksErr) return `<div class="td-err">Cannot load today's list: ${h(st.tasksErr)} <button class="tbtn" data-td="tasks-retry">Retry</button></div>`;
    if (!tl) return taskDay() ? '<div class="td-empty"><span class="spin"></span>Loading today\'s list…</div>' : '<div class="td-empty"><span class="spin"></span>Reading the day…</div>';
    let msg = tl.readOnly ? `<div class="td-note-line">The list of ${h(tl.day)} is read-only</div>` : '';
    if (seed && canEdit() && !items.length && store.get(KEEP.seeded, '') !== tl.day) msg += seedCard(m);
    return msg;
  }

  // pendingChip is the deadline the next task added takes, which a click drops.
  function pendingChip() {
    const pending = u.dueInfo(st.pendingDue, { day: taskDay() || '', now: Date.now() });
    return pending ? `<button class="dash-chip td-due" data-td="add-due-clear" title="The task you add next takes this deadline; click to drop it"><span class="dc-text">${h(pending.text)} ×</span></button>` : '';
  }

  // paintAdd readies an Add a task box (a: its parts) for the list as it is: off while the list cannot
  // be read or changed, saying why; while it loads, it takes what is typed.
  function paintAdd(a) {
    const tl = st.tasks;
    a.add.classList.toggle('hidden', st.tasksOff || (!!tl && !!tl.readOnly));
    a.addIn.disabled = !!st.tasksErr || (!canEdit() && !!tl);
    a.addIn.title = st.tasksErr ? `Today's list cannot take a task: ${st.tasksErr}` : '';
    patch(a.addChip, pendingChip());
  }

  const byDoneAt = (a, b) => ms(b.doneAt) - ms(a.doneAt);

  // paintListCard paints What's on my list today?: how many are left and done, and whether the list
  // rolled over; a done meter; the seeding card on a new day; Add a task; the open tasks in their
  // order then the latest done, CARD_TASKS rows of them, the last saying how many more are open past
  // them (opening the list's sheet); the suggestions and the tasks done.
  function paintListCard(m) {
    const p = st.parts.list, tl = st.tasks, items = list(tl && tl.items), done = items.filter(i => i.done);
    const order = tl ? u.orderTasks(items, { day: taskDay() || '', now: m.now }) : [];
    const rolled = tl && tl.carriedFrom && items.some(i => +i.carried > 0) ? `<span class="tq-dim" title="${h('The open tasks of ' + tl.carriedFrom + ' carried over')}">rolled over from ${h(u.weekdayOf(tl.carriedFrom))}</span>` : '';
    patch(p.open, openText(tl ? `All ${items.length}` : 'All'));
    const unread = st.tasksOff ? 'Today\'s list needs the terminals, which are off here' : st.tasksErr ? `<span class="tq-err">Cannot load today's list: ${h(st.tasksErr)}</span>`
      : taskDay() ? 'Loading today\'s list…' : 'Reading the day…';
    patch(p.lead, !tl ? lead(GHOST, unread) : items.length ? lead(order.length, `left · <b>${done.length} of ${items.length}</b> done`, rolled) : lead(0, 'tasks yet', rolled));
    patch(p.viz, items.length ? `<div class="tq-meter" title="${h(`${done.length} of ${items.length} done`)}">${[...done, ...order].map(i => `<i${i.done ? ' class="on"' : ''}></i>`).join('')}</div>` : '');
    patch(p.pre, tl ? listNotes(m, true) : st.tasksErr ? '<div class="tq-note"><button class="tbtn" data-td="tasks-retry">Retry</button></div>' : '');
    paintAdd(p);
    const shown = order.slice(0, order.length > CARD_TASKS ? CARD_TASKS - 1 : CARD_TASKS), rest = order.slice(shown.length);
    const more = rest.length ? [{ id: 't:more', html: `<li class="tq-item tq-tmore" data-id="t:more"><span class="tq-mark"></span><button class="tq-say" data-td="card-open" data-q="list" ` +
      `title="${h(rest.map(t => t.text).join('\n'))}">+${rest.length} more to do</button></li>` }] : [];
    patchList(p.items, [...[...shown, ...done.slice().sort(byDoneAt).slice(0, Math.max(0, CARD_TASKS - shown.length - more.length))].map(cardTaskRow), ...more]);
    patch(p.foot, tl ? [m.open.length ? `<button class="tq-link" data-td="card-open" data-q="list" data-at="suggestions">${plural(m.open.length, 'suggestion')}</button>` : '',
      `<span>${plural(done.length, 'task')} done today</span>`].filter(Boolean).join(SEP) : '');
  }

  // ---- What's getting old?

  const laneName = it => (it.col === 'parked' ? 'Parked' : dashutil.TICKET_STATUSES.includes(it.status) ? P.statusLabel(it.status) : it.col);

  // agedWords say an item of What's getting old? in full: its lane, since when it started (≈ when the
  // journal did not see it start), when it last moved and whom it waits on, its next step; a to-do
  // issue how long it is open or untouched, and its summary.
  function agedWords(it, now) {
    if (it.col === 'todo') {
      return `${it.key}: in Jira's To Do, ${it.measure === 'created' ? `open ${u.dayWords(it.age)} days, untouched ${u.dayWords(it.idle)}` : `untouched ${u.dayWords(it.idle)} days`}${it.title ? '\n' + it.title : ''}`;
    }
    return `${it.label}: ${laneName(it)}, started ${it.approx ? '≈' : ''}${u.dayWords(it.age)} days ago, ${it.idle < DAY_MS ? `moved ${u.waitAgo(now - it.idle, now)}` : `idle ${u.dayWords(it.idle)} days`}` +
      `${it.col === 'parked' ? '' : `, waits on ${WAITS_ON[it.who] || it.who}`}${it.next ? '\nnext: ' + it.next : ''}`;
  }

  // agingChart draws open work by age (a: todayutil.agingView's) in a card width px wide: a column per
  // lane from the to-do lane to the review lane, Parked apart; a dot per item at its age in days (those
  // past AGING.days at the top), coloured by whom it waits on, stepping aside from one it would cover;
  // the 5-day line; the oldest old item of the to-do lane, in flight and Parked named, but where its
  // name would cover another's.
  function agingChart(a, width, now) {
    const G = AGING, y = d => G.base - (Math.min(d, G.days) / G.days) * (G.base - G.top);
    const lanes = a.cols.filter(c => c.id !== 'parked'), step = (G.right - G.left) / lanes.length;
    const cx = col => (col === 'parked' ? G.parked : G.left + step * (lanes.findIndex(c => c.id === col) + 0.5));
    const placed = [];
    for (const c of a.cols) {
      let k = 0, prev = -Infinity;
      for (const it of a.items.filter(i => i.col === c.id).sort((p, q) => p.days - q.days)) {
        const yy = y(it.days);
        k = Math.abs(yy - prev) < G.step ? k + 1 : 0;
        prev = yy;
        placed.push({ it, x: cx(c.id), y: yy, dx: k ? (k % 2 ? 1 : -1) * G.step * Math.ceil(k / 2) : 0 });
      }
    }
    const dots = placed.map(p => `<g class="tq-dot" transform="translate(${p.dx} 0)" data-act="${p.it.col === 'todo' ? 'start' : 'details'}" data-key="${h(p.it.key)}">` +
      `<circle class="hit" cx="${p.x.toFixed(2)}%" cy="${p.y.toFixed(1)}" r="${G.hit}"><title>${h(agedWords(p.it, now))}</title></circle>` +
      `<circle class="${AGE_DOT[p.it.who] || 'a-none'}" cx="${p.x.toFixed(2)}%" cy="${p.y.toFixed(1)}" r="${G.dot}"/></g>`).join('');
    const boxes = [], labels = [];
    for (const it of a.labelled) {
      const p = placed.find(q => q.it.key === it.key);
      if (!p) continue;
      const text = `${it.label} · ${Math.floor(it.days)}d`, left = p.x > 50, at = (p.x / 100) * width + p.dx, wide = text.length * G.char;
      const box = { x0: left ? at - G.gap - wide : at + G.gap, x1: left ? at - G.gap : at + G.gap + wide, y0: p.y - G.line + 3.5, y1: p.y + 3.5 };
      if (boxes.some(b => b.x0 < box.x1 && box.x0 < b.x1 && b.y0 < box.y1 && box.y0 < b.y1)) continue;
      boxes.push(box);
      labels.push(`<text class="lbl" x="${p.x.toFixed(2)}%" y="${(p.y + 3.5).toFixed(1)}" dx="${(left ? -G.gap : G.gap) + p.dx}" text-anchor="${left ? 'end' : 'start'}">${h(text)}</text>`);
    }
    const old = y(u.OLD_DAYS);
    const grid = G.grid.map(d => `<line class="grid" x1="${G.left - 1}%" x2="100%" y1="${y(d)}" y2="${y(d)}"/>`).join('');
    const yNames = G.ticks.map(d => `<text x="0" y="${(y(d) + 3.5).toFixed(1)}">${d ? d + 'd' : '0'}</text>`).join('');
    const xNames = a.cols.map((c, i) => `<text class="xl" x="${cx(c.id).toFixed(2)}%" y="${G.names}" text-anchor="middle">${h(c.name)}</text>` +
      `<text class="xs" x="${cx(c.id).toFixed(2)}%" y="${i % 2 ? G.stagger : G.names}" text-anchor="middle">${h(c.name)}</text>`).join('');
    const said = a.old.length ? `${a.old.map(i => `${i.label} ${Math.floor(i.days)} days`).join(', ')} ${a.old.length === 1 ? 'is' : 'are'} past ${u.OLD_DAYS} days` : `nothing is past ${u.OLD_DAYS} days`;
    return `<svg class="tq-plot tq-aging" height="${G.height}" role="img" aria-label="${h(`Open work by its age: ${said}`)}">${grid}<line class="base" x1="${G.left - 1}%" x2="100%" y1="${G.base}" y2="${G.base}"/>` +
      `<line class="thresh" x1="${G.left - 1}%" x2="${G.right + 0.5}%" y1="${old}" y2="${old}"/><line class="thresh" x1="${G.sep + 1}%" x2="100%" y1="${old}" y2="${old}"/>` +
      `<text class="threshl" x="0" y="${(old + 3.5).toFixed(1)}">${u.OLD_DAYS}d</text><line class="sep" x1="${G.sep}%" x2="${G.sep}%" y1="${G.top - 6}" y2="${G.base + 6}"/>` +
      `${yNames}${xNames}${dots}${labels.join('')}</svg>`;
  }

  // agedItem is a row under the aging chart (g: agingView's group): an old ticket in flight, which opens
  // its details; or the old parked or to-do issues as one, which opens the sheet at them.
  function agedItem(g, m) {
    const tail = `<span class="tq-where">${h(g.idleWords)}</span><span class="tq-age" data-tone="${h(g.tone)}">${h(g.age)}</span>`;
    if (g.kind === 'flight') {
      const i = g.items[0];
      return { id: 'ag:' + i.key, html: `<li class="tq-item" data-id="${h('ag:' + i.key)}"><span class="tq-mark"><i class="lg ${AGE_DOT[i.who] || 'a-none'}"></i></span>` +
        `<button class="tq-say" data-act="details" data-key="${h(i.key)}" title="${h(agedWords(i, m.now))}"><b class="tq-key">${h(i.label)}</b> ${h(laneName(i).toLowerCase())} · started ${i.approx ? '≈' : ''}${Math.floor(i.days)}d ago</button>${tail}</li>` };
    }
    const name = g.kind === 'parked' ? `${g.items.length} parked` : `${g.items.length} ${P.laneName('todo').toLowerCase()}`;
    return { id: 'ag:' + g.kind, html: `<li class="tq-item" data-id="${h('ag:' + g.kind)}"><span class="tq-mark"><i class="lg ${g.kind === 'parked' ? 'a-park' : 'a-none'}"></i></span>` +
      `<button class="tq-say" data-td="card-open" data-q="aging" data-at="${g.kind}" title="${h(g.items.map(i => agedWords(i, m.now)).join('\n'))}"><b class="tq-key">${name}</b> ${h(g.items.map(i => i.label).join(', '))}</button>${tail}</li>` };
  }

  const LEGEND = '<span class="tq-legend" aria-hidden="true"><span><i class="lg a-you"></i>you</span><span><i class="lg a-agent"></i>agent</span><span><i class="lg a-rev"></i>reviewers</span><span><i class="lg a-none"></i>nobody</span></span>';

  // paintAgingCard paints What's getting old? (todayutil.agingView): how much open work is past
  // OLD_DAYS, the aging chart, a row per kind of old (the last saying how many more), and how much in
  // flight moved today.
  function paintAgingCard(m) {
    const p = st.parts.aging, a = m.aging;
    patch(p.open, openText('In progress'));
    if (!a) {
      patch(p.lead, lead(GHOST, 'Waiting for the board…'));
      [p.viz, p.pre, p.foot].forEach(n => patch(n, ''));
      patchList(p.items, []);
      return;
    }
    patch(p.lead, a.old.length ? lead(a.old.length, `open past ${u.OLD_DAYS} days`, LEGEND) : lead(okMark, `Nothing has sat still for ${u.OLD_DAYS} days`, LEGEND));
    patch(p.viz, agingChart(a, p.viz.clientWidth || 400, m.now));
    const up = m.prog.footer.upNext;
    patch(p.pre, !a.inFlight.length && up.length ? `<div class="tq-note">No ticket in progress · up next from Jira: ${up.map(i => `<button class="td-ref" data-act="start" data-key="${h(i.key)}" title="${h(`Start a ticket session: ${i.summary}`)}">${h(i.key)}</button>`).join(' ')}</div>` : '');
    const rows = a.groups.map(g => agedItem(g, m)), cut = rows.length > CARD_AGED ? CARD_AGED - 1 : rows.length;
    const hidden = a.groups.slice(cut).reduce((n, g) => n + g.items.length, 0);
    patchList(p.items, [...rows.slice(0, cut), ...(hidden ? [{ id: 'ag:more', html: `<li class="tq-item" data-id="ag:more"><span class="tq-mark"></span><button class="tq-say" data-td="card-open" data-q="aging">+${hidden} more past ${u.OLD_DAYS} days</button></li>` }] : [])]);
    const n = a.inFlight.length;
    patch(p.foot, `<span>${n ? `In flight: ${a.movedToday === n ? `all ${n} moved today` : `${a.movedToday} of ${n} moved today`}` : 'No ticket in flight'}</span>${SEP}<button class="tq-link" data-act="view" data-view="board">Board ›</button>`);
  }

  // ---- What did I do yesterday?

  // copyButtons are Copy standup and Copy detailed, short in a narrow card (inCard), off until
  // yesterday is read.
  function copyButtons(inCard) {
    const ready = !!st.today;
    const button = (td, long, short, tip) => `<button class="tbtn sm" data-td="${td}" title="${h(ready ? tip : 'Copy waits until yesterday is read')}"${ready ? '' : ' disabled'}>${ICON.copy}` +
      (inCard ? `<span class="tq-wide">${long}</span><span class="tq-narrow">${short}</span>` : `<span>${long}</span>`) + '</button>';
    return `<span class="tq-copies">${button('copy-standup', 'Copy standup', 'Standup', 'Copy standup: Yesterday and Today as bullets, plain text')}` +
      `${button('copy-detailed', 'Copy detailed', 'Detailed', 'Copy detailed: each ticket with its events and times, your PRs and reviews with their links, as plain text that reads as Markdown')}</span>`;
  }

  // countsWords are what yesterday counts (y: todayutil.yesterdayView's), those at zero left out: the
  // first number apart for a card's lead.
  function countsWords(y) {
    return [[y.tickets.length, 'ticket', 'tickets'], [y.reviews.length, 'PR reviewed', 'PRs reviewed'], [y.closed.length, 'closed out', 'closed out']].filter(([n]) => n)
      .map(([n, one, many]) => ({ n, words: n === 1 ? one : many }));
  }

  // workedChip is a ticket worked on yesterday: its key, a no-ticket item its title; its details, or
  // with its ticket off the board the activity in the sheet.
  function workedChip(t) {
    const tip = [`${t.key}${t.title ? ' · ' + t.title : ''}`, t.what, t.prompts ? `${plural(t.prompts, 'prompt')} in ${plural(t.sessions, 'session')}` : ''].filter(Boolean).join('\n');
    const open = ticketOf(t.key) ? `data-act="details" data-key="${h(t.key)}"` : `data-td="card-open" data-q="yesterday" data-at="${h(t.key)}"`;
    return `<button class="tq-chip tq-chip-k" ${open} title="${h(tip)}">${h(clip(t.label, WORKED_LABEL))}</button>`;
  }

  const prChipLink = (e, tip) => `<a class="tq-chip" href="${h(e.url)}" target="_blank" rel="noopener noreferrer" title="${h(tip)}">${h(e.ref || u.prShort(e.url))}</a>`;

  // paintYesterdayCard paints What did I do yesterday? (todayutil.yesterdayView): the window, the
  // copies, how many tickets were worked on, PRs reviewed and tickets closed out, and the prompts;
  // then as chips the tickets worked on, your PRs merged and opened, the reviews you gave and the
  // close-outs; the window's lists. It waits for, or says why it cannot read, the day digest.
  function paintYesterdayCard(m) {
    const p = st.parts.yesterday, t = st.today, y = m.yday, w = obj(t && t.windows && t.windows.yesterday);
    patch(p.sub, t ? `<span title="${h(u.windowTip(w))}">${h(y.label)}</span>` : '');
    patch(p.ctl, copyButtons(true));
    patch(p.open, openText(''));
    if (!t) {
      const why = yesterdayUnread();
      patch(p.lead, lead(GHOST, why ? `<span class="tq-err">Cannot read the day: ${h(why)}</span>` : 'Reading yesterday…'));
      patch(p.viz, why ? '<div class="tq-note"><button class="tbtn" data-td="today-retry">Retry</button>The copies wait until yesterday is read</div>' : '');
      patch(p.foot, '');
      return;
    }
    const counts = countsWords(y), [first] = counts, prompts = `<span class="tq-dim"><span class="tq-narrow">${h(y.label)} · </span>${plural(y.prompts, 'prompt')}</span>`;
    const yours = y.merged.length + y.opened.length;
    patch(p.lead, first ? lead(first.n, [first.words, ...counts.slice(1).map(c => `<b>${c.n}</b> ${c.words}`)].join(' · '), prompts)
      : yours ? lead(yours, yours === 1 ? 'PR of yours merged or opened' : 'PRs of yours merged or opened', prompts) : lead(GHOST, `Nothing recorded for ${h(y.label)}`, y.prompts ? prompts : ''));
    const rows = [
      ['Worked on', y.tickets.map(workedChip)],
      ['Merged', y.merged.map(e => prChipLink(e, oneLine(e.title || e.text)))],
      ['Opened', y.opened.map(e => prChipLink(e, oneLine(e.title || e.text)))],
      ['Reviewed', y.reviews.map(e => prChipLink(e, `${u.prTitle(e.title)} · ${e.author} · ${String(e.state || '').toLowerCase()} ${u.hhmm(e.at)}`))],
      ['Closed out', y.closed.map(k => (ticketOf(k) ? `<button class="tq-chip tq-chip-k" data-act="details" data-key="${h(k)}">${h(k)}</button>` : `<span class="tq-chip tq-chip-k">${h(k)}</span>`))],
    ].filter(([, chips]) => chips.length);
    patch(p.viz, rows.length ? `<div class="tq-dids">${rows.map(([label, chips]) => `<div class="tq-did"><span class="tq-did-l">${label}</span><span class="tq-chips">${chips.join('')}</span></div>`).join('')}</div>` : '');
    patch(p.foot, [...y.tasks.map(d => `<button class="tq-link" data-td="past-tasks" data-key="${h(d.day)}" title="Show that day's list">${h(weekday(d.day))}'s list: ${d.done} of ${d.total} done</button>`),
      '<button class="tq-link" data-td="card-open" data-q="yesterday">Standup and activity ›</button>'].join(SEP));
  }

  // ---- How am I doing?

  // periodSeg is How am I doing?'s period picker: Day, Week and Month as a radio group.
  const periodSeg = per => `<span class="tq-seg" role="radiogroup" aria-label="Period">${PERIODS.map(([id, label]) => `<button role="radio" data-td="period" data-p="${id}" aria-checked="${id === per}" tabindex="${id === per ? 0 : -1}"${id === per ? ' class="on"' : ''}>${label}</button>`).join('')}</span>`;

  // columnWords say a column of a tile: its days and its count, at least, partly recorded (a floor of
  // nothing) or not recorded, and the keys it counts.
  function columnWords(b) {
    const value = b.cover === 'none' ? 'not recorded' : b.cover === 'part' ? (+b.value ? `at least ${b.value}` : 'partly recorded') : String(b.value);
    const keys = list(b.keys), named = keys.slice(0, COLUMN_KEYS).join(', ') + (keys.length > COLUMN_KEYS ? ', …' : '');
    return `${b.from === b.to ? shortDay(b.from) : `${shortDay(b.from)} – ${shortDay(b.to)}`}: ${value}${named ? '\n' + named : ''}`;
  }

  // tileHTML is a tile of How am I doing? (t: todayutil.throughput's, or the fallback's): its count,
  // how it moved against the period before, and a column per period, the current in the accent, one
  // the history reaches in part faint, one it does not reach a stub (stubs alone with no history).
  function tileHTML(t, per) {
    const value = u.countWords(t.value, t.cover), prev = u.countWords(t.prev, t.prevCover), d = t.delta, last = t.buckets.length - 1;
    const max = Math.max(1, ...t.buckets.map(b => +b.value || 0));
    const columns = t.buckets.length ? t.buckets.map((b, i) => `<i class="${b.cover === 'none' ? 'nr' : i === last ? 'now' : ''}${b.cover === 'part' ? ' part' : ''}" ` +
      `style="height:${b.cover === 'none' ? 1 : Math.max(2, ((+b.value || 0) / max) * 100).toFixed(1)}%" title="${h(columnWords(b))}"></i>`).join('')
      : '<i class="nr" style="height:1%"></i>'.repeat(u.PERIODS[per].n);
    const arrow = d == null ? '' : d > 0 ? `<span class="tq-up">↑${d}</span> ` : d < 0 ? `<span class="tq-down">↓${-d}</span> ` : '= ';
    return `<div class="tq-tile" title="${h(`${t.label}: ${value}, against ${prev} ${PERIOD_WORDS[per][1]}`)}"><div class="tq-tile-l">${h(t.label)}</div><div class="tq-tile-v">${h(value)}</div>` +
      `<div class="tq-tile-d">${arrow}vs ${h(prev)}</div><div class="tq-cols" aria-hidden="true">${columns}</div></div>`;
  }

  // fallbackTiles stand in for the history's tiles until it answers: the last 7 days, from the day's
  // stats (shipped, against the 7 before) and GitHub's activity (merged and reviewed); nothing for a day
  // or a month.
  function fallbackTiles(m, per) {
    const none = { value: null, cover: 'none', prev: null, prevCover: 'none', delta: null, buckets: [] };
    if (per !== PERIOD || !st.today) return MEASURES.map(([id, label]) => ({ id, label, ...none }));
    const shipped = obj(obj(st.today.stats).shipped), n = +shipped.n || 0, before = +shipped.prev || 0;
    const counted = new Map(u.statTiles({ today: st.today, inbox: st.inbox, data: m.data, now: m.now }).map(t => [t.id, /^\d+$/.test(t.value) ? +t.value : null]));
    const github = (id, label) => ({ id, label, ...none, value: counted.get(id), cover: counted.get(id) == null ? 'none' : 'full' });
    return [{ id: 'shipped', label: 'Shipped', value: n, cover: 'full', prev: before, prevCover: 'full', delta: n - before, buckets: [] }, github('merged', 'PRs merged'), github('reviews', 'Reviews given')];
  }

  // historyWords say why How am I doing? draws no history yet: off here, failing, or being read.
  const historyWords = () => (st.historyOff ? 'The history needs the terminals, which are off here' : st.historyErr ? `History unavailable: ${st.historyErr}` : 'Reading the history…');

  // paintMetricsCard paints How am I doing?: the period picker; the tiles of Shipped, PRs merged and
  // Reviews given (todayutil.throughput) for the period against the one before; what they compare, and
  // whether the history reaches only part of them.
  function paintMetricsCard(m) {
    const p = st.parts.metrics, per = period(), tiles = m.tput.length ? m.tput : fallbackTiles(m, per);
    patch(p.ctl, periodSeg(per));
    patch(p.open, openText('Details'));
    patch(p.viz, `<div class="tq-tiles">${tiles.map(t => tileHTML(t, per)).join('')}</div>`);
    const partly = tiles.some(t => t.cover === 'part' || t.prevCover === 'part' || t.buckets.some(b => b.cover === 'part'));
    patch(p.foot, !m.tput.length ? `<span>${h(historyWords())}</span>${st.historyErr ? `${SEP}<button class="tq-link" data-td="history-retry">Retry</button>` : ''}`
      : `<span>${PERIOD_WORDS[per][0]}</span>${partly ? `${SEP}<span title="the history reaches only part of that period yet">≥ partly recorded</span>` : ''}`);
  }

  // ---- the sheet

  // openSheet opens a card's detail in the sheet, in place of another's; at says where in it: an
  // action, a fold or a PR, which it opens, and the keyboard goes there.
  function openSheet(id, at = '') {
    if (!st.cards[id]) return;
    st.sheet = { id, at };
    if (id === 'waiting' && at === 'gone-quiet' && folded('gone-quiet')) toggleFold('gone-quiet');
    else if (id === 'waiting' && at && at !== 'turns') st.open.add('a:' + at);
    if (id === 'list' && at === 'suggestions' && folded('suggestions')) toggleFold('suggestions');
    if (id === 'yesterday' && at) { store.set(KEEP.recapTab, 'activity'); st.groupsOpen.add('grp:' + at); }
    if (id === 'wrap' && at) { const x = model().board.mine.find(b => b.prs.some(pr => pr.url === at)); if (x) st.open.add(x.id); }
    st.sheetEl.classList.remove('hidden');
    placeSheet();
    render();
    const spot = CSS.escape(at), body = st.secs['sheet-' + id];
    const target = at && ({ waiting: at === 'gone-quiet' ? '[data-fold="gone-quiet"]' : at === 'turns' ? '[data-id="s:turns"] + .td-x' : `[data-id="a:${spot}"]`, wrap: `[data-id="${spot}"]`,
      list: '[data-fold="suggestions"]', aging: `[data-foot="${spot}"]`, yesterday: `[data-id="grp:${spot}"] [data-td="group"]` }[id]);
    const to = (target && body.querySelector(target)) || body.querySelector('[tabindex="0"], button, a[href], input:not([disabled])') || st.sheetEl.querySelector('[data-td="sheet-close"]');
    if (to) { to.focus({ preventScroll: true }); to.scrollIntoView({ block: 'nearest' }); }
  }

  // closeSheet closes the sheet, the keyboard going back to its card (giveBack).
  function closeSheet(giveBack = true) {
    const s = st.sheet;
    if (!s) return;
    st.sheet = null;
    render();
    if (giveBack) focusCard(s.id);
  }

  // focusCard gives a card the keyboard, as the grid's one tab stop, and brings it into view.
  function focusCard(id) {
    const c = st.cards[id];
    if (!c) return;
    setGridAt(id);
    c.focus({ preventScroll: true });
    c.scrollIntoView({ block: 'nearest' });
  }

  // setGridAt makes a card the grid's tab stop.
  function setGridAt(id) {
    st.gridAt = id;
    for (const c of st.gridEl.children) c.tabIndex = c.dataset.q === id ? 0 : -1;
  }

  // paintSheet paints the open sheet: its head, then its card's body (SHEETS); its card is lit.
  function paintSheet(m) {
    const s = st.sheet;
    st.sheetEl.classList.toggle('hidden', !s);
    for (const [id] of CARDS) st.cards[id].classList.toggle('tq-on', sheetIs(id));
    if (!s) return;
    st.sheetEl.dataset.q = s.id;
    for (const [id] of CARDS) st.secs['sheet-' + id].classList.toggle('hidden', id !== s.id);
    const { sub, ctl = '' } = SHEETS[s.id](m, st.sheets[s.id]);
    patch(st.sheetParts.title, h(QUESTION[s.id]));
    patch(st.sheetParts.sub, sub);
    patch(st.sheetParts.ctl, ctl);
  }

  // sectionHead is a section's head in a sheet's list: its name (or a fold), how many, and a note.
  const sectionHead = (id, title, n, note = '') => ({ id: 's:' + id, html: `<li class="tq-shead" data-id="s:${id}"><h3>${title} <span class="tq-n">${n}</span>${note ? `<span class="tq-snote">${h(note)}</span>` : ''}</h3></li>` });

  // waitingSheet is Who's waiting on me?'s detail: the actions blocked on you (agents first, then
  // people, the oldest first), at their turn, with your agents, and gone quiet (folded), each a row
  // with its key and lane.
  function waitingSheet(m, b) {
    const w = m.wait;
    if (!m.queue) { patchList(b.list, [{ id: 'msg', html: '<li class="td-empty" data-id="msg">Waiting for the board…</li>' }]); return { sub: '' }; }
    const row = (a, o = {}) => { const g = m.groupOf.get(a.id); return actionRow(a, m, g && g.agent, { where: true, ...o }); };
    const turns = w.turns.ticks.map(t => t.action), rows = [sectionHead('blocked', 'Blocked on you', w.blocked.length, 'agents first, then people; the oldest first'), ...[...w.agents, ...w.people].map(a => row(a))];
    if (!w.blocked.length) rows.push({ id: 'none', html: '<li class="td-empty" data-id="none">Nobody is blocked on you</li>' });
    if (turns.length) rows.push(sectionHead('turns', 'At your turn', turns.length, 'its turn ended: reply, or let it be'), ...turns.map(a => row(a)));
    if (w.flight.length) rows.push(sectionHead('flight', 'With your agents', w.flight.length), ...w.flight.map(a => row(a, { by: true })));
    if (w.quiet.length) {
      const f = folded('gone-quiet');
      rows.push(sectionHead('gone-quiet', `<button class="td-fold" data-td="fold" data-fold="gone-quiet" aria-expanded="${!f}">${f ? ICON.chev : ICON.caret}Gone quiet</button>`, w.quiet.length, 'untouched for days'),
        ...(f ? [] : w.quiet.map(a => row(a))));
    }
    patchList(b.list, rows);
    return { sub: `<b>${w.blocked.length}</b> blocked on you${SEP}<b>${w.turns.n}</b> at your turn${SEP}${w.flight.length} with your agents${SEP}${w.quiet.length} gone quiet${SEP}` +
      `<button class="tq-link" data-td="card-open" data-q="wrap">${plural(w.upkeep.length, 'PR step')}</button> in What can I wrap up?${SEP}${h(reviewWords(w, true))}` };
  }

  // inboxLines are the PR inbox's messages: GitHub off, the inbox or GitHub failing, the budget low,
  // GitHub being read, or nothing open once it was read.
  function inboxLines(ib, b, read) {
    if (st.inboxOff) return [`<div class="td-empty">${h(githubOff())}</div>`];
    const lines = [];
    if (st.inboxErr) lines.push(`<div class="td-err">Cannot read the inbox: ${h(st.inboxErr)} <button class="tbtn" data-td="inbox-retry">Retry</button></div>`);
    if (ib && ib.error) lines.push(`<div class="td-err">GitHub: ${h(ib.error)}</div>`);
    if (ib && ib.rate && ib.rate.low) lines.push(`<div class="td-note-line">GitHub budget low: next fetch ${h(ib.rate.resetAt ? u.hhmm(ib.rate.resetAt) : 'later')}</div>`);
    if ((!ib && !st.inboxErr) || (ib && !ib.fetchedAt && ib.refreshing)) lines.push('<div class="td-empty"><span class="spin"></span>Checking GitHub…</div>');
    if (read && !b.mine.length && !b.others.length && !b.quiet.length) lines.push('<div class="td-empty">No open pull requests</div>');
    return lines;
  }

  // askSpaceOn reports whether the page has PR workspaces (CB.askSpace, askspace.js): a worktree at a
  // PR's head beside an agent to ask about it.
  const askSpaceOn = () => !!(CB.askSpace && typeof CB.askSpace.openPR === 'function');
  const prSpaceButton = url => (askSpaceOn() && u.isPR(url)
    ? `<button class="icon-btn td-prspace" data-td="pr-space" data-url="${h(url)}" title="Open PR workspace: its head in a worktree, beside an agent to ask about it" aria-label="Open PR workspace">${ICON.prSpace}</button>` : '');

  // pillHTML is a PR's pill in its block (todayutil.prBoard's): its ref, the new dot and its marks,
  // dashed and dim while a draft; its title, reasons and since when it is in your court as its tooltip.
  const markHTML = k => `<span class="td-pill-mark"${k.tone ? ` data-tone="${h(k.tone)}"` : ''} title="${h(k.tip)}">${h(k.text)}</span>`;
  const pillHTML = p => `<a class="td-pill" href="${h(p.url)}" target="_blank" rel="noopener noreferrer" title="${h(p.tip)}"${p.draft ? ' data-draft' : ''}>` +
    `<span class="td-pill-ref">${h(p.ref)}</span>${p.isNew ? NEW_DOT : ''}${p.marks.map(markHTML).join('')}</a>`;

  // reachOf is what a row's ⋯ offers of its key: Details, or Start session… for a key the board lacks
  // (once the board is read); nothing for no key.
  const reachOf = (key, m) => (!key ? [] : ticketOf(key) ? [detailsOf(key)] : m.data ? [startOf(key)] : []);

  // blockRow is a ticket's block of the PR inbox (todayutil.prBoard's): its label, what your PRs of it
  // are at (whose they are and the oldest's age, of someone else's), then a pill per PR; open, a line
  // per PR (prLine) in their place. Its ⋯ offers its ticket and + Today, but for a block of no key.
  function blockRow(x, m) {
    const mine = x.id.startsWith('p:'), board = !!ticketOf(x.key), open = isOpen(x.id);
    const right = mine ? (x.kind === 'off-board' && m.data ? tagHTML({ text: 'not on the board', tip: `The board has no ticket ${x.key}` }) : '') + (x.summary ? `<span class="td-dim">${h(x.summary)}</span>` : '')
      : (x.author && x.kind !== 'author' ? `<span class="td-dim">${h(x.author)}</span>` : '') + `<span class="td-age">${time(x.since, 'wait', 'Waiting on you since')}</span>`;
    return { id: x.id, html: `<li class="td-row td-x td-pblock" data-id="${h(x.id)}" tabindex="0" aria-expanded="${open}"><div class="td-main">` +
      `<div class="td-line">${labelHTML(x, m)}${rightEnd(right, x.key ? hoverActs() : '')}</div>${open ? '' : `<div class="td-pills">${x.prs.map(pillHTML).join('')}</div>`}</div>` +
      (x.key ? moreActs([...reachOf(x.key, m), ...(board ? [showOf(x.key)] : [])], x.id, moveAlong(x.key, m), m) : '') + '</li>' };
  }

  // prLine is a PR's line under its open block (x; null in the Quiet fold): its ref with the new dot and
  // its marks, its title (dim while a draft; whose, of someone else's) and since when it is in your
  // court, then its reasons in words. ⧉, Open ↗ and ⋯ on hover; + Today adds its pr:, review: or
  // rereview: suggestion.
  function prLine(p, x, m) {
    const url = p.url, key = x ? x.key : '', mine = !!x && x.id.startsWith('p:'), title = u.bareTitle(p.title);
    const suggestion = mine ? (p.turn === 'you' ? 'pr:' + url : '') : x ? ['review:', 'rereview:'].map(s => s + url).find(id => m.byId.has(id)) || '' : '';
    const add = { text: x ? `Follow up on ${p.ref}` : `Look at ${p.ref}: new commits after your review`, ref: { ticket: key, pr: url }, suggestion };
    return { id: url, html: `<li class="td-row td-x td-pline" data-id="${h(url)}" tabindex="0"${p.draft ? ' data-draft' : ''}><div class="td-main"><div class="td-line">` +
      `${prLink(url, p.ref, 'td-ref', p.tip)}${p.isNew ? NEW_DOT : ''}${p.marks.map(markHTML).join('')}${title ? `<span class="td-title" title="${h(p.title)}">${h(title)}</span>` : ''}` +
      `${!mine && p.author ? `<span class="td-dim">${h(p.author)}</span>` : ''}` +
      rightEnd(`<span class="td-age">${time(p.since, 'wait', 'In your court since')}</span>`, hoverActs({ href: url, label: 'Open ↗' }, `Open ${p.ref} on GitHub`, prSpaceButton(url))) + '</div>' +
      `${p.why ? `<div class="td-sub td-dim" title="${h(p.why)}">${h(p.why)}</div>` : ''}</div>` +
      moreActs([{ td: 'pr-space', url, label: `PR workspace: ${p.ref}` }, ...reachOf(key, m)], 'pl:' + url, add, m) + '</li>' };
  }

  // prRows are the PR inbox's rows: your blocks and the rest of them on GitHub; once GitHub was read
  // (read), Reviewing, other people's blocks and the rest of theirs; then the Quiet fold. A PR shows
  // one line at most.
  function prRows(b, m, read) {
    const shown = new Set();
    const lines = (x, prs) => prs.filter(p => !shown.has(p.url)).map(p => { shown.add(p.url); return prLine(p, x, m); });
    const blocks = xs => xs.flatMap(x => [blockRow(x, m), ...(isOpen(x.id) ? lines(x, x.prs) : [])]);
    const more = name => b.more.filter(x => x.id === 'more:' + name).map(x => ({ id: x.id,
      html: `<li class="td-group sub" data-id="${h(x.id)}"><a class="td-link" href="${h(x.url)}" target="_blank" rel="noopener noreferrer">+${x.n || ''} more on GitHub</a></li>` }));
    const rows = [...blocks(b.mine), ...more('mine')];
    if (read) rows.push({ id: 'g:reviewing', html: `<li class="td-group" data-id="g:reviewing">Reviewing${b.others.length ? '' : ' · nothing requested'}</li>` });
    rows.push(...blocks(b.others), ...more('requested'), ...more('reviewing'));
    if (!b.quiet.length) return rows;
    const f = folded('quiet'), refs = b.quiet.map(p => p.ref).join(' · ');
    rows.push({ id: 'g:quiet', html: `<li class="td-group sub" data-id="g:quiet"><button class="td-fold" data-td="fold" data-fold="quiet" aria-expanded="${!f}">` +
      `${f ? ICON.chev : ICON.caret}Quiet: new commits after your review · ${b.quiet.length}</button><span class="td-foldnames" title="${h(refs)}">${h(refs)}</span></li>` });
    return f ? rows : [...rows, ...lines(null, b.quiet)];
  }

  // footLines are the tickets in progress's footer: those waiting for release, the parked ones (their
  // gate, Jira disagreeing, ⊖ the ticket check blocked them, why in the tooltip), Jira's work the board
  // does not track and Up next from Jira.
  function footLines(footer) {
    const blocked = t => (t.blocked ? `Ticket check blocked${t.since ? ' since ' + u.stamp(t.since) : ''}: ${t.why}` : '');
    const keyButton = (t, tip, marks = '') => `<button class="td-ref" data-act="details" data-key="${h(t.key)}" title="${h(tip.filter(Boolean).join('\n'))}">${h(t.key)}${marks}${t.blocked ? ' ⊖' : ''}</button>`;
    const lines = [];
    if (footer.release.length) lines.push(`<div class="td-foot-line" data-foot="release"><span class="td-foot-label">Waiting for release</span>${footer.release.map(t => keyButton(t, [t.jira ? 'Jira: ' + t.jira : '', blocked(t)])).join('')}</div>`);
    if (footer.parked.length) {
      lines.push(`<div class="td-foot-line" data-foot="parked" tabindex="-1"><span class="td-foot-label">Parked ${footer.parked.length}</span>` +
        `${footer.parked.map(t => keyButton(t, [t.next, t.mismatch && t.jira ? 'Jira: ' + t.jira : '', blocked(t)], `${t.gate ? ' (gate)' : ''}${t.mismatch ? ' !' : ''}`)).join('')}</div>`);
    }
    if (footer.untracked) lines.push(`<div class="td-foot-line"><button class="td-link" data-act="untracked" data-menu title="In-progress Jira issues the board does not track">Jira work not on the board ${footer.untracked}</button></div>`);
    if (footer.upNext.length) lines.push(`<div class="td-foot-line"><span class="td-foot-label">Up next from Jira</span>${footer.upNext.map(i => `<button class="td-ref" data-act="start" data-key="${h(i.key)}" title="${h(`Start a ticket session: ${i.summary}`)}">${h(i.key)}</button>`).join('')}</div>`);
    return lines;
  }

  // wrapSheet is What can I wrap up?'s detail: the PR inbox whole (your blocks by ticket, Reviewing,
  // the Quiet fold), then the tickets waiting for release and the parked ones.
  function wrapSheet(m, b) {
    const ib = st.inbox, read = !!(ib && ib.fetchedAt), board = m.board;
    patch(b.msg, inboxLines(ib, board, read).join(''));
    patchList(b.list, prRows(board, m, read));
    patch(b.foot, footLines(m.prog.footer).join(''));
    const counts = [board.counts.mine ? `<b>${board.counts.mine}</b> yours` : '', board.counts.reviewing ? `<b>${board.counts.reviewing}</b> reviewing` : '', read ? `read from GitHub ${time(ib.fetchedAt, 'ago', 'Read')}` : ''];
    return { sub: counts.filter(Boolean).join(SEP) };
  }

  // listSheet is What's on my list today?'s detail: today's list whole, with every control.
  function listSheet(m, b) {
    const tl = st.tasks, items = list(tl && tl.items), done = items.filter(i => i.done), order = tl ? u.orderTasks(items, { day: taskDay() || '', now: m.now }) : [];
    paintAdd(b);
    patch(b.msg, listNotes(m, true) + (tl && !items.length ? '<div class="td-empty">No tasks yet. Add one, or take a suggestion.</div>' : ''));
    patch(b.openHead, order.length ? `To do <span class="tq-n">${order.length}</span>` : '');
    patchList(b.open, order.map(t => taskRow(t, m, 'sheet-list')));
    patch(b.suggs, canEdit() ? suggestionsBlock(m) : '');
    patch(b.doneHead, done.length ? `Done <span class="tq-n">${done.length}</span>` : '');
    patchList(b.done, done.slice().sort(byDoneAt).map(t => taskRow(t, m, 'sheet-list')));
    const rolled = tl && tl.carriedFrom && items.some(i => +i.carried > 0) ? `rolled over from ${h(u.weekdayOf(tl.carriedFrom))}${SEP}` : '';
    return { sub: tl ? `<b>${done.length} of ${items.length}</b> done${SEP}${rolled}a key or PR link links a task, “by Friday” sets its deadline` : '' };
  }

  // whoChip is who moves a ticket in progress (todayutil.progressView's who): its agent, a button doing
  // its act; else you, the ticket check, CI, reviewers or nobody.
  function whoChip(r) {
    if (r.agent) return agentChip(r.agent, 'td-who', ' data-who="agent"');
    const [mark, words, tip] = WHO_CHIP[r.who] || WHO_CHIP.nobody, running = r.prs.filter(p => p.ci === 'running').map(p => u.prShort(p.url));
    return `<span class="td-who" data-who="${h(r.who)}" title="${h(r.who === 'ci' ? `CI runs on ${running.join(', ')}` : tip)}">${mark} ${h(words)}</span>`;
  }

  // progressRow is a ticket in progress (todayutil.progressView's row): its label, then its tags, ↻,
  // who moves it and its lane with the time in status, its next step under it (whole once open). On
  // hover its agent's act (else Details), and in ⋯ the ticket, its sessions and + Today.
  function progressRow(r, m) {
    const open = isOpen(r.id), primary = (r.agent && r.agent.act) || detailsOf(r.key);
    const hover = hoverActs(primary, r.agent && r.agent.act ? actName(primary, r.agent.name) : `Details of ${r.label}`);
    const right = rightEnd(`${r.tags.map(tagHTML).join('')}${flightChip(r)}${whoChip(r)}${laneChip(r)}`, hover);
    const next = r.next ? `<div class="td-sub td-dim${open ? ' td-wrap' : ''}" title="${h(r.next)}">next: ${h(r.next)}</div>` : '';
    return { id: r.id, html: `<li class="td-row td-x td-mrow" data-id="${h(r.id)}" tabindex="0" aria-expanded="${open}"><div class="td-main"><div class="td-line">${labelHTML(r, m)}${right}</div>${next}</div>` +
      moreActs([detailsOf(r.key), showOf(r.key), ...sessionActs(r.key, m)], r.id, moveAlong(r.key, m), m, primary) + '</li>' };
  }

  // inProgressRows are a ticket's rows in progress: its row and, open, the lines under it (its status,
  // the actions in flight, those gone quiet).
  function inProgressRows(r, m) {
    if (!isOpen(r.id)) return [progressRow(r, m)];
    const status = statusLine(r, ticketOf(r.key)), gone = m.queue ? m.queue.quiet.filter(a => a.key === r.key) : [];
    return [progressRow(r, m), ...(status ? [expRow(r.id, 'status', status)] : []), ...flightRows(r, m),
      ...gone.map(a => expRow(r.id, 'quiet:' + a.id, `gone quiet: ${h(a.verb)}${SEP}${time(a.since, 'wait', 'Since')}`))];
  }

  // todoLine is the old to-do issues of What's getting old?, the oldest first, each a Start session….
  function todoLine(m) {
    const old = list(m.aging && m.aging.old).filter(i => i.col === 'todo');
    return old.length ? `<div class="td-foot-line" data-foot="todo" tabindex="-1"><span class="td-foot-label">${h(P.laneName('todo'))} past ${u.OLD_DAYS} days</span>` +
      old.map(i => `<button class="td-ref" data-act="start" data-key="${h(i.key)}" title="${h(`${agedWords(i, m.now)}\nClick: Start session…`)}">${h(i.key)} · ${Math.floor(i.days)}d</button>`).join('') + '</div>' : '';
  }

  // agingSheet is What's getting old?'s detail: every ticket in progress, the one started longest ago
  // first or by lane, then the footer's lines and the old to-do issues.
  function agingSheet(m, b) {
    const pv = u.progressView(m.data, m.queue || EMPTY_QUEUE, { inbox: st.inbox, statusSince: m.statusSince, journalSince: m.journalSince, now: m.now, every: true });
    const byLane = store.get(KEEP.byLane, false) === true, age = new Map(list(m.aging && m.aging.items).map(i => [i.key, i.age]));
    const rows = pv.rows.slice().sort((x, y) => (age.get(y.key) || 0) - (age.get(x.key) || 0));
    const out = byLane ? u.ACTIVE_LANES.flatMap(lane => { const xs = rows.filter(r => r.lane === lane); return xs.length ? [{ id: 'lane:' + lane, html: `<li class="td-group" data-id="lane:${lane}">${h(P.statusLabel(lane))} · ${xs.length}</li>` }, ...xs.flatMap(r => inProgressRows(r, m))] : []; })
      : rows.flatMap(r => inProgressRows(r, m));
    patchList(b.list, m.data ? (out.length ? out : [{ id: 'none', html: '<li class="td-empty" data-id="none">No work in progress</li>' }]) : [{ id: 'msg', html: '<li class="td-empty" data-id="msg">Waiting for the board…</li>' }]);
    patch(b.foot, todoLine(m) + footLines(pv.footer).join(''));
    const a = m.aging;
    return { sub: a ? `<b>${pv.total}</b> in progress${SEP}<b>${a.old.length}</b> open past ${u.OLD_DAYS} days${SEP}the longest started first` : '',
      ctl: `<button class="tbtn sm" data-td="aging-order" aria-pressed="${byLane}" title="Group the tickets by their lane">By lane</button>` };
  }

  function recapTab() { const t = store.get(KEEP.recapTab, 'standup'); return RECAP_TABS.some(([id]) => id === t) ? t : 'standup'; }

  function activityGroup(g, m) {
    if (g.kind === 'ticket') {
      const id = 'grp:' + g.key, open = st.groupsOpen.has(id);
      const summary = g.events.slice(-2).map(e => oneLine(e.text)).join('; ');
      const prompts = +g.prompts ? `${plural(+g.prompts, 'prompt')} in ${plural(+g.sessions || 0, 'session')}` : '';
      const approx = g.events.some(e => e.approx) ? ' <span class="td-dim" title="rebuilt, not recorded">≈</span>' : '';
      return `<li class="td-act" data-id="${h(id)}"><div class="td-line"><button class="td-fold" data-td="group" data-fold="${h(id)}" aria-expanded="${open}">${open ? ICON.caret : ICON.chev}</button>` +
        (ticketOf(g.key) ? `<button class="td-key" data-act="details" data-key="${h(g.key)}">${h(g.key)}</button>` : `<span class="td-key">${h(g.key)}</span>`) +
        `<span class="td-title" title="${h(summary)}">${h([summary, prompts].filter(Boolean).join(' · '))}</span>${approx}<span class="spacer"></span>` +
        addButton('act:' + g.key, { text: `Follow up on ${g.key}`, ref: { ticket: g.key, pr: '' }, suggestion: '' }, m) + '</div>' +
        (open ? `<ul class="td-events">${g.events.map(e => `<li><span class="td-dim">${h(u.weekdayOf(e.at))} ${h(u.hhmm(e.at))}</span> ${e.url && u.isPR(e.url) ? prLink(e.url, oneLine(e.text)) : h(oneLine(e.text))}${e.approx ? ' <span class="td-dim">≈</span>' : ''}</li>`).join('')}</ul>` : '') + '</li>';
    }
    if (g.kind === 'closeout') {
      const keys = list(g.events).map(e => e.key);
      return `<li class="td-act"><div class="td-line"><span class="td-act-label">Closed out</span><span class="td-title">${h(u.shortKeys(keys).join(' '))}</span>${g.events[0] ? `<span class="td-dim">${h(u.weekdayOf(g.events[0].at))}${g.events.some(e => e.approx) ? ' ≈' : ''}</span>` : ''}</div></li>`;
    }
    if (g.kind === 'reviews') {
      return `<li class="td-act"><div class="td-line"><span class="td-act-label">Reviews</span><span class="td-title">Reviewed ${plural(g.events.length, 'PR')}: ${g.events.map(e => `${prLink(e.url, e.ref)}${e.state ? ` (${h(e.state.toLowerCase().replace('_', ' '))})` : ''}`).join(', ')}</span></div></li>`;
    }
    if (g.kind === 'prs') return `<li class="td-act"><div class="td-line"><span class="td-act-label">Other PRs</span><span class="td-title">${g.events.map(e => prLink(e.url, oneLine(e.text))).join(', ')}</span></div></li>`;
    if (g.kind === 'tasks') {
      return `<li class="td-act"><div class="td-line"><span class="td-act-label">Tasks</span>${list(g.days).map(d => `<button class="td-link" data-td="past-tasks" data-key="${h(d.day)}" title="Show that day's list">${d.done} of ${d.total} done on ${h(weekday(d.day))}</button>`).join(' ')}</div></li>`;
    }
    if (g.kind === 'no-ticket') return `<li class="td-act"><div class="td-line"><span class="td-act-label">No ticket</span><span class="td-title">${h(g.project)} · ${plural(+g.prompts || 0, 'prompt')} in ${plural(+g.sessions || 0, 'session')}</span></div></li>`;
    return '';
  }

  function activityBody(m) {
    const t = st.today;
    if (!t) return st.todayErr || st.todayOff ? `<div class="td-empty">The recorded activity needs the day digest: ${h(st.todayErr || 'not available here')}</div>` : '<div class="td-empty"><span class="spin"></span>Reading the day…</div>';
    const w = obj(t.windows), out = [];
    for (const [name, title, win] of [['yesterday', `Yesterday: ${u.windowLabel(w.yesterday)}`, w.yesterday], ['today', 'Today so far', w.today]]) {
      const groups = u.recapView(t.recap && t.recap[name], st.inbox && st.inbox.activity, win);
      const label = name === 'yesterday' ? (obj(w.yesterday).label || 'that day') : 'today';
      out.push(`<div class="td-act-head" title="${h(u.windowTip(win))}">${h(title)}</div>`, groups.length ? `<ul class="td-acts-list">${groups.map(g => activityGroup(g, m)).join('')}</ul>` : `<div class="td-empty">Nothing recorded for ${h(label)}</div>`);
    }
    const since = Date.parse((t.journal && t.journal.since) || ''), from = Date.parse(obj(w.yesterday).from || '');
    if (!since || (from && since > from)) out.push('<div class="td-note-line">≈ rebuilt, not recorded</div>');
    return out.join('') + sourceLines(t);
  }

  // sourceLines are the day digest's sources it could not read, a muted line each saying what it
  // left out.
  const sourceLines = t => Object.entries(obj(t && t.sources)).filter(([, why]) => why).map(([src, why]) => `<div class="td-note-line" title="${h(src)}">${h(why)}</div>`).join('');

  // yesterdayUnread is why the day digest, which yesterday comes from, cannot be read: '' while it
  // is on its way or read.
  const yesterdayUnread = () => (st.today ? '' : st.todayErr || (st.todayOff ? 'the day digest is not available here' : ''));

  // standupBody is the Standup tab: yesterday's bullets and today's, as Copy standup copies them.
  function standupBody(m) {
    const v = m.yday.standup, t = st.today, w = obj(t && t.windows && t.windows.yesterday), unread = yesterdayUnread();
    const bullets = items => `<ul class="td-bullets">${items.map(b => `<li>${h(b)}</li>`).join('')}</ul>`;
    const yesterday = !t ? (unread ? `<div class="td-err">Cannot read yesterday: ${h(unread)}</div>` : '<div class="td-empty"><span class="spin"></span>Reading yesterday…</div>')
      : v.yesterday.length ? bullets(v.yesterday) : '<div class="td-empty">Nothing recorded</div>';
    return `<div class="td-standup"><div class="td-act-head" title="${h(u.windowTip(w))}">Yesterday${w.label ? ' · ' + h(u.windowLabel(w)) : ''}</div>${yesterday}` +
      `<div class="td-act-head">Today</div>${v.today.length ? bullets(v.today) : '<div class="td-empty">Nothing planned yet</div>'}${sourceLines(t)}</div>`;
  }

  // yesterdaySheet is What did I do yesterday?'s detail: the Standup and Activity tabs with both
  // copies, the window and what it counts.
  function yesterdaySheet(m, b) {
    const tab = recapTab(), t = st.today, y = m.yday, w = obj(t && t.windows && t.windows.yesterday);
    const tabs = RECAP_TABS.map(([id, label]) => `<button class="td-tab" role="tab" data-td="recap-tab" data-tab="${id}" aria-selected="${id === tab}" tabindex="${id === tab ? 0 : -1}">${label}</button>`).join('');
    patch(b.tabs, `<div class="td-tabs" role="tablist" aria-label="Standup or activity">${tabs}</div><span class="spacer"></span>${copyButtons(false)}`);
    patch(b.body, tab === 'standup' ? standupBody(m) : activityBody(m));
    if (!t) return { sub: '' };
    const span = ms(w.from) && ms(w.to) ? `${h(y.label)}, ${h(u.hhmm(w.from))} to ${h(weekday(u.dayKey(ms(w.to), t.dayStart)))} ${h(u.hhmm(w.to))}` : h(y.label);
    return { sub: [`<span title="${h(u.windowTip(w))}">${span}</span>`, ...countsWords(y).map(c => `<b>${c.n}</b> ${c.words}`), plural(y.prompts, 'prompt')].join(SEP) };
  }

  // extraTiles are the rest of what the old Last 7 days showed (todayutil.statTiles' tooltips): the
  // cycle time, what is in progress, the badge, the prompts a day and the overseer's spend.
  function extraTiles(m) {
    const s = obj(st.today && st.today.stats), cyc = obj(s.cycleDays), spend = agentOn() && st.brief ? st.brief.spend || null : null, q = m.queue;
    const tips = new Map(u.statTiles({ today: st.today, inbox: st.inbox, data: m.data, needs: q ? q.now : 0, waiting: q ? q.flight : 0, quiet: q ? q.quiet.length : 0, spend, now: m.now }).map(t => [t.id, t.tip]));
    const tile = (id, label, value, sub, extra = '') => `<div class="tq-tile" title="${h(tips.get(id) || '')}"><div class="tq-tile-l">${h(label)}</div><div class="tq-tile-v">${h(value)}</div><div class="tq-tile-d">${h(sub)}</div>${extra}</div>`;
    const prompts = list(s.prompts).map(v => +v || 0), top = Math.max(1, ...prompts), days = list(s.days);
    const columns = `<div class="tq-cols" aria-hidden="true">${prompts.map((v, i) => `<i class="${i === prompts.length - 1 ? 'now' : ''}" style="height:${Math.max(2, (v / top) * 100).toFixed(1)}%" title="${h(`${days[i] || ''}: ${v}`)}"></i>`).join('')}</div>`;
    return [tile('cycle', 'Cycle time', (+cyc.n || 0) >= 3 ? plural(+cyc.median, 'day') : '—', `median of ${plural(+cyc.n || 0, 'ticket')}, last ${cyc.windowDays || 28} days`),
      tile('progress', 'In progress', String(m.prog.total), 'tickets in flight'), tile('needs', 'Needs you', String(q ? q.now : 0), "the Today tab's badge"),
      prompts.length ? tile('prompts', 'Prompts/day', `${prompts[prompts.length - 1]} today`, 'the last 7 days', columns) : '',
      spend ? tile('overseer', 'Overseer', `$${(+spend.todayUSD || 0).toFixed(2)}`, `today · $${(+spend.weekUSD || 0).toFixed(2)} in 7 days`) : ''].join('');
  }

  // bucketTable is the columns of How am I doing?'s tiles as a table (the accessible twin): a row a
  // period, the newest first.
  function bucketTable(tiles, per) {
    const rows = tiles[0].buckets.map((b, i) => `<tr><td>${h(b.from === b.to ? shortDay(b.from) : `${shortDay(b.from)} – ${shortDay(b.to)}`)}</td>` +
      `${tiles.map(t => `<td>${h(u.countWords(t.buckets[i].value, t.buckets[i].cover))}</td>`).join('')}</tr>`).reverse().join('');
    return `<h3 class="tq-sh">${PERIOD_WORDS[per][2]}<span class="tq-snote">the table the columns draw</span></h3><table class="tq-table"><thead><tr><th scope="col">${PERIOD_WORDS[per][3]}</th>` +
      `${tiles.map(t => `<th scope="col">${h(t.label)}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table>`;
  }

  // metricsSheet is How am I doing?'s detail: the period's tiles, every other stat, and the table of
  // its columns.
  function metricsSheet(m, b) {
    const per = period(), tiles = m.tput.length ? m.tput : fallbackTiles(m, per);
    patch(b.tiles, tiles.map(t => tileHTML(t, per)).join('') + extraTiles(m));
    patch(b.table, m.tput.length ? bucketTable(m.tput, per) : `<div class="td-empty">${h(historyWords())}</div>`);
    return { sub: `${PERIOD_WORDS[per][0]}; the other periods the same way. ≥: the history reaches only part of that period yet`, ctl: periodSeg(per) };
  }

  // SHEETS paint a card's detail into its body (b: its parts), answering its head's line of counts
  // (sub) and its own controls (ctl).
  const SHEETS = { waiting: waitingSheet, wrap: wrapSheet, list: listSheet, aging: agingSheet, yesterday: yesterdaySheet, metrics: metricsSheet };

  // ---- Today settings

  // SETTINGS are the switches of Today settings, each on until unchecked and kept under KEEP[id]: its
  // label and its tooltip.
  const SETTINGS = [
    ['first', 'Open Today first each morning', 'The first Dashboard visit of a day shows Today'],
    ['autoBrief', 'Brief me automatically on the first visit each day', 'The first time Today shows on a day without a briefing, the overseer writes one'],
    ['taskAgent', 'Tidy new tasks with the agent', 'A small model tidies what you type into a task: its title, deadline, links and refs'],
  ];
  const START_HINT = 'A time before it belongs to the day before. It must be before noon.';
  const START_OFF = 'Set day_start in the config: changing it here needs the terminals, which are off here';

  // openSettings shows Today settings, a dialog of the app's look (the .modal and .form of app.css,
  // the checkboxes and hints of .dash-new): the switches, which apply at once, and the time the day
  // starts at, which Save or Enter sends (POST /api/today/settings), the server's error under it;
  // once saved, Today reads its day again. Esc, Close or a click outside close it and the keyboard
  // goes back to the gear. The keyboard stays inside while it shows: Tab goes round, a click on its
  // text keeps it, and focus moved out comes back; the keys typed in it are its own (data-own-keys,
  // outside the page onKey listens on).
  function openSettings() {
    closeSettings(false);
    const back = $('#modalBack'), off = st.todayOff;
    let current = u.dayStartInForce(store.get(KEEP.dayStart, ''), st.today && st.today.dayStart), busy = false;
    const m = document.createElement('div');
    m.className = 'modal dash-new td-settings';
    m.tabIndex = -1;
    m.setAttribute('data-own-keys', ''); // keys typed here are the dialog's alone
    m.setAttribute('role', 'dialog');
    m.setAttribute('aria-modal', 'true');
    m.setAttribute('aria-labelledby', 'tdSettingsHead');
    m.innerHTML = '<div class="form"><h2 id="tdSettingsHead">Today settings</h2>' +
      SETTINGS.map(([id, label, tip]) => `<label class="ds-check" title="${h(tip)}"><input type="checkbox" data-opt="${id}"${store.get(KEEP[id], true) !== false ? ' checked' : ''}><span>${h(label)}</span></label>`).join('') +
      `<label for="tdSettingsStart">Day starts at</label><div class="td-start"><input id="tdSettingsStart" type="time" min="00:00" max="11:59" value="${h(current)}" aria-describedby="tdSettingsHint"${off ? ' disabled' : ''}>` +
      '<button type="button" class="btn td-start-save" disabled>Save</button><span class="td-start-note" role="status"></span></div>' +
      `<div class="dn-hint" id="tdSettingsHint">${h(off ? START_OFF : START_HINT)}</div><div class="err" role="alert"></div>` +
      '<div class="row-btns"><button type="button" class="btn primary cancel">Close</button></div></div>';
    document.body.appendChild(m);
    back.classList.remove('hidden');
    const [input, save, note, err] = ['#tdSettingsStart', '.td-start-save', '.td-start-note', '.err'].map(s => $(s, m));
    const change = () => u.dayStartChange(input.value, current, input.validity.badInput);
    const ready = () => { save.disabled = off || busy || !change(); };
    const keepIn = e => { if (!m.contains(e.target) && !(e.target.closest && e.target.closest('.cf-dialog'))) m.querySelector('[data-opt]').focus(); };

    const close = giveBack => {
      document.removeEventListener('focusin', keepIn);
      m.remove();
      st.settings = null;
      if (document.querySelector('.modal')) return;
      back.classList.add('hidden');
      back.onclick = null;
      if (giveBack && st.gearEl.isConnected) st.gearEl.focus({ preventScroll: true });
    };

    // saveStart sends the day start typed, the keyboard staying on its field, then reads the day
    // again, which may have moved; the field shows the time the server answered, or why it refused.
    async function saveStart() {
      const c = change();
      if (off || busy || !c) return;
      input.focus();
      note.textContent = '';
      err.textContent = c.error || '';
      if (c.error) return;
      busy = true;
      ready();
      const r = await request('POST', 'today/settings', { day_start: c.send }).catch(failed);
      busy = false;
      const saved = r.ok && r.json && typeof r.json.day_start === 'string' ? r.json.day_start : null;
      if (saved !== null) {
        current = saved;
        store.set(KEEP.dayStart, saved);
        loadToday(true);
      }
      if (!m.isConnected) return;
      if (saved !== null) { input.value = saved; note.textContent = 'Saved'; } else err.textContent = `Cannot save it: ${said(r)}`;
      ready();
    }

    for (const box of m.querySelectorAll('[data-opt]')) box.addEventListener('change', () => { store.set(KEEP[box.dataset.opt], box.checked); render(); });
    input.addEventListener('input', () => { note.textContent = ''; err.textContent = ''; ready(); });
    save.onclick = saveStart;
    $('.cancel', m).onclick = () => close(true);
    back.onclick = () => close(true);
    m.addEventListener('keydown', e => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(true); }
      else if (e.key === 'Enter' && e.target === input) { e.preventDefault(); saveStart(); }
      else if (e.key === 'Tab') {
        const controls = [...m.querySelectorAll('input, button')].filter(c => !c.disabled);
        const to = u.tabTrap(controls.indexOf(document.activeElement), controls.length, e.shiftKey);
        if (to >= 0) { e.preventDefault(); controls[to].focus(); }
      }
    });
    document.addEventListener('focusin', keepIn);
    st.settings = { close };
    m.querySelector('[data-opt]').focus();
  }

  function closeSettings(giveBack = true) {
    if (st.settings) st.settings.close(giveBack);
  }

  // ---- tasks: operations

  // op posts an operation on today's list and takes the list it answers: {ok, json} or {ok: false,
  // status, text}. A newer day's list (409 with day) reads the day again.
  async function op(body) {
    const d = taskDay();
    if (!d) return { ok: false, status: 0, text: 'the day is not known yet' };
    st.taskSeq++;
    const r = await request('POST', 'today/tasks', { day: d, ...body }).catch(failed);
    if (r.ok && r.json && Array.isArray(r.json.items)) {
      if (d === taskDay()) setTasks(r.json);
      return { ok: true, json: r.json };
    }
    if (r.status === 409 && r.json && r.json.day) loadToday();
    return { ok: false, status: r.status, text: said(r) };
  }

  // change applies a change to the list at once and posts it; a failure puts the list back as it
  // was, saying why.
  async function change(local, body, what) {
    const before = st.tasks;
    if (before && local) { st.tasks = { ...before, items: local(list(before.items)) }; render(); }
    const r = await op(body);
    if (!r.ok) {
      if (st.tasks !== before && before) st.tasks = before;
      toast(`Cannot ${what}: ${r.text}`, 6000);
      loadTasks();
    }
    render();
    return r;
  }

  // newId is the task an add made: the one the answer has that the list did not.
  const newId = (before, after) => { const had = new Set(list(before).map(i => i.id)); const n = list(after).find(i => !had.has(i.id)); return n ? n.id : ''; };

  async function addTask(add) {
    const before = list(st.tasks && st.tasks.items);
    const r = await op({ op: 'add', text: add.text, ref: add.ref || { ticket: '', pr: '' }, ...(add.suggestion ? { suggestion: add.suggestion } : {}), source: add.source || 'typed', ...(add.due ? { due: add.due } : {}) });
    if (!r.ok) { toast(`Cannot add “${clip(add.text, 60)}”: ${r.text}`, 6000); render(); return ''; }
    render();
    if (r.json.duplicate) { toast('Already on today\'s list'); return ''; }
    return newId(before, r.json.items);
  }

  // addTyped adds what was typed into an Add a task box (inp): parsed at once (todayutil.parseTaskText:
  // refs, the deadline), then, with the setting on, tidied by the task agent. The text stays in the
  // box when the add fails.
  async function addTyped(inp) {
    const typed = inp.value.trim();
    if (!typed || !canEdit()) return;
    const pre = u.parseTaskText(typed, { day: taskDay(), prs: knownPRs(), projects: projects() });
    const due = st.pendingDue || pre.due;
    inp.value = '';
    st.pendingDue = '';
    const id = await addTask({ text: pre.text, ref: pre.ref, source: 'typed', due });
    if (!id) { if (!inp.value) inp.value = typed; render(); return; }
    if (store.get(KEEP.taskAgent, true) !== false) tidy(id, typed, { edit: false });
  }

  // addInput is the Add a task box N gives the keyboard: the list sheet's while it shows, else the card's.
  const addInput = () => (sheetIs('list') ? st.sheets.list.addIn : st.parts.list.addIn);

  // tidy asks the task agent (POST /api/today/tasks/parse) to tidy a task from what was typed, and
  // applies its answer unless the task changed meanwhile; the row says it is tidying while the agent
  // works, and offers Undo after. An edit's tidy sends the task as it stood (current), so "push it to
  // Friday" works, and makes the links and notes the answer's. It answers what became of it,
  // {status} of TIDY, a failure with why: errors and timeouts leave the task as it is.
  async function tidy(id, typed, { edit, current = null, before = null }) {
    const item = task(id);
    if (!item) return { status: TIDY.skipped };
    const sent = u.snapshot(item);
    st.tidying.add(id);
    render();
    const r = await request('POST', 'today/tasks/parse', { day: taskDay(), text: typed, ...(edit && current ? { current } : {}) }).catch(failed);
    st.tidying.delete(id);
    render();
    const answer = r.ok ? u.checkAnswer(r.json) : null;
    if (answer && answer.kind) st.kinds.set(id, answer.kind);
    const now = task(id);
    if (!now || JSON.stringify(u.snapshot(now)) !== JSON.stringify(sent)) return { status: TIDY.skipped };
    if (!answer) return { status: TIDY.failed, why: r.ok ? 'it gave no title' : said(r) };
    const plan = u.tidyPlan(now, answer, { replace: edit, keepDue: !edit });
    if (plan.changed && !(await applyPlan(id, plan))) return { status: TIDY.skipped };
    if (plan.changed || edit) st.tidied.set(id, { label: edit ? 're-tidied' : `tidied from “${clip(oneLine(typed), 80)}”`, before: before || sent, note: answer.note });
    render();
    return { status: TIDY.answered };
  }

  // applyPlan runs what todayutil.tidyPlan says: the update, a deadline cleared, the resources
  // removed and added. false when an operation failed (the rest are not tried).
  async function applyPlan(id, plan) {
    const steps = [];
    if (plan.update) steps.push({ op: 'update', id, ...plan.update });
    if (plan.dueOp !== null) steps.push({ op: 'due', id, due: '' });
    for (const rid of plan.remove) steps.push({ op: 'resource_delete', id, rid });
    for (const resource of plan.add) steps.push({ op: 'resource_add', id, resource });
    for (const s of steps) {
      const r = await op(s);
      if (!r.ok) { toast(`Cannot change the task: ${r.text}`, 6000); loadTasks(); return false; }
    }
    return true;
  }

  async function undoTidy(id) {
    const t = task(id), entry = st.tidied.get(id);
    if (!t || !entry) return;
    st.tidied.delete(id);
    await applyPlan(id, u.tidyPlan(t, entry.before, { replace: true }));
    render();
  }

  function setDone(id, done) {
    const at = new Date().toISOString();
    return change(items => items.map(i => (i.id === id ? { ...i, done, doneAt: done ? at : '' } : i)), { op: 'update', id, done }, done ? 'check it' : 'uncheck it');
  }

  // remove deletes a task at once, with an Undo toast that puts it back where it was (the restore
  // op, with its id, fields and resources); the keyboard goes to its neighbour in the same part of the
  // page (sec).
  async function remove(id, sec) {
    const before = st.tasks, items = list(before && before.items), at = items.findIndex(i => i.id === id), t = items[at];
    if (!t) return;
    const next = neighbour(id, sec);
    st.tasks = { ...before, items: items.filter(i => i.id !== id) };
    if (next) focusRow(next, sec); else render();
    const r = await op({ op: 'delete', id });
    if (!r.ok) {
      st.tasks = before;
      toast(`Cannot delete “${clip(oneLine(t.text), 60)}”: ${r.text}`, 6000);
      loadTasks();
      focusRow(id, sec);
      return;
    }
    render();
    const item = r.json.deleted || t;
    undoToast(`Deleted “${clip(oneLine(t.text), 60)}”`, () => restore(item, at, sec));
  }

  async function restore(item, index, sec) {
    const r = await op({ op: 'restore', item, index });
    if (r.ok) { render(); focusRow(item.id, sec); return; }
    if (r.status === 400) {
      const id = await addTask({ text: item.text, ref: item.ref, suggestion: item.suggestion, source: item.source, due: item.due });
      if (id) focusRow(id, sec);
      return;
    }
    toast(`Cannot bring it back: ${r.text}`, 6000);
  }

  // neighbour is the task row to focus once a task goes: the next one in its part of the page, else
  // the one before.
  function neighbour(id, sec) {
    const rows = [...secEl(sec).querySelectorAll('.td-task[data-id]')], i = rows.findIndex(r => r.dataset.id === id);
    const n = rows[i + 1] || rows[i - 1];
    return n ? n.dataset.id : '';
  }

  // focusRow gives a task's row the keyboard, in its part of the page (sec) when it shows there.
  function focusRow(id, sec) {
    render();
    const sel = `.td-task[data-id="${CSS.escape(id)}"]`, row = secEl(sec).querySelector(sel) || st.page.querySelector(sel);
    if (row) row.focus({ preventScroll: false });
  }

  // move moves an open task up or down among those in the user's order (overdue and due today ones
  // sort by their deadline).
  function move(id, dir, sec) {
    const items = list(st.tasks && st.tasks.items), shown = u.orderTasks(items, { day: taskDay() || '', now: Date.now() });
    const p = shown.findIndex(i => i.id === id), q = p + dir;
    if (p < 0 || q < 0 || q >= shown.length) return;
    const tier = t => { const d = u.dueInfo(t.due, { day: taskDay() || '', now: Date.now() }); return d && d.tier < 2 ? d.tier : 2; };
    if (tier(shown[p]) < 2 || tier(shown[q]) < 2) { toast('Overdue tasks and those due today sort by their deadline'); return; }
    const to = items.findIndex(i => i.id === shown[q].id);
    change(all => { const out = all.filter(i => i.id !== id); out.splice(to, 0, all.find(i => i.id === id)); return out; }, { op: 'move', id, index: to }, 'move it').then(() => focusRow(id, sec));
  }

  function setDue(id, due) {
    return change(items => items.map(i => (i.id === id ? { ...i, due } : i)), { op: 'due', id, due }, due ? 'set its deadline' : 'clear its deadline');
  }

  async function addResource(id, resource) {
    const r = await op({ op: 'resource_add', id, resource });
    if (!r.ok) toast(`Cannot add it: ${r.text}`, 6000);
    st.expanded.add(id);
    render();
  }

  function removeResource(id, rid) {
    return change(items => items.map(i => (i.id === id ? { ...i, resources: list(i.resources).filter(x => x.id !== rid) } : i)), { op: 'resource_delete', id, rid }, 'remove it');
  }

  // upload sends files to a task, one request each (POST /api/today/tasks/files).
  async function upload(id, files) {
    const all = [...files], ok = all.filter(f => f.size <= FILE_MAX);
    for (const f of all.filter(f => f.size > FILE_MAX)) toast(`${f.name} is ${u.fileSize(f.size)}; a task takes files of 25 MB at most`, 6000);
    if (!ok.length) return;
    st.expanded.add(id);
    st.uploading.set(id, (st.uploading.get(id) || 0) + ok.length);
    render();
    for (const f of ok) {
      const form = new FormData();
      form.append('file', f, f.name);
      const r = await request('POST', `today/tasks/files?day=${encodeURIComponent(taskDay() || '')}&id=${encodeURIComponent(id)}`, form).catch(failed);
      st.uploading.set(id, Math.max(0, (st.uploading.get(id) || 1) - 1));
      if (r.ok && r.json && Array.isArray(r.json.items)) setTasks(r.json);
      else if (r.ok) loadTasks();
      else toast(`Cannot upload ${f.name}: ${said(r)}`, 6000);
      render();
    }
    if (!st.uploading.get(id)) st.uploading.delete(id);
    render();
  }

  // ---- tasks: the edit bar

  // startEdit turns a task's row, in the part of the page it was asked from (sec), into a text bar
  // holding the task as one sentence (todayutil.taskPhrase), its files kept as they are.
  function startEdit(id, sec) {
    const t = task(id);
    if (!t || t.done || !canEdit()) return;
    if (st.editing) cancelEdit(false);
    const files = list(t.resources).filter(r => r.kind === 'file').length;
    const phrase = u.taskPhrase(t, { day: taskDay() || '' });
    st.editing = { id, sec, phrase, html: `<li class="td-row td-task editing" data-id="${h(id)}"><div class="td-edit"><input class="td-edit-in" data-td="edit-input" type="text" spellcheck="false" autocomplete="off" value="${h(phrase)}" ` +
      `aria-label="The task as one sentence: Enter saves, Esc cancels">${files ? `<span class="td-edit-files" title="An edit never touches the files">+ ${plural(files, 'file')} kept</span>` : ''}</div>` +
      `<div class="td-edit-hint">Enter saves${store.get(KEEP.taskAgent, true) !== false ? ' and the agent tidies it' : ''} · Esc cancels</div></li>` };
    render();
    const inp = secEl(sec).querySelector('[data-td="edit-input"]');
    if (inp) { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); }
  }

  function cancelEdit(refocusRow = true) {
    const e = st.editing;
    if (!e) return;
    st.editing = null;
    if (refocusRow) focusRow(e.id, e.sec); else render();
  }

  // saveEdit applies the retyped sentence: todayutil.parsePhrase reads it and todayutil.editTarget
  // says what applies at once (all of it, or only the deadline and the new links while the agent
  // makes sense of the words: an instruction such as "push it to Friday", or a new title), then the
  // agent re-tidies it. New words the agent gave no answer for make the task what the sentence says,
  // and a toast tells why. The row offers Undo, which brings everything back as it was.
  async function saveEdit(value) {
    const e = st.editing, t = e && task(e.id);
    if (!t) { cancelEdit(false); return; }
    const text = value.trim();
    st.editing = null;
    if (!text || text === e.phrase) { focusRow(t.id, e.sec); return; }
    const before = u.snapshot(t), current = JSON.parse(JSON.stringify(t)), agent = store.get(KEEP.taskAgent, true) !== false;
    const parsed = u.parsePhrase(text, { day: taskDay() || '', prs: knownPRs(), projects: projects(), current: t });
    const { target, replace, fallback } = u.editTarget(t, text, parsed, { agent });
    focusRow(t.id, e.sec);
    const plan = u.tidyPlan(t, target, { replace });
    let edited = plan.changed && await applyPlan(t.id, plan);
    const tidied = agent ? await tidy(t.id, text, { edit: true, current, before }) : null;
    if (tidied && tidied.status === TIDY.failed && fallback) {
      const now = task(t.id), rest = now ? u.tidyPlan(now, fallback, { replace: true }) : null;
      if (rest && rest.changed && await applyPlan(t.id, rest)) edited = true;
      toast(`The agent did not tidy it, so the task reads as you typed it (${clip(tidied.why, TOAST_WHY)})`, 6000);
    }
    if (edited && (!tidied || tidied.status !== TIDY.answered)) st.tidied.set(t.id, { label: 'edited', before });
    render();
  }

  // ---- tasks: menus and popovers

  function taskMenu(id, anchor) {
    const t = task(id);
    if (!t || !CB.menu) return;
    const ref = obj(t.ref), editable = canEdit(), sec = secOf(anchor);
    CB.menu.openAt(anchor, [
      { label: t.work ? 'Open Its Work' : 'Work on This…', action: () => work(id), disabled: !editable },
      { label: 'Edit', kbd: 'Enter', action: () => startEdit(id, sec), disabled: !editable },
      { label: 'Due…', action: () => duePop(id, rowAnchor(id, '[data-td="due"]', sec)), disabled: !editable },
      '-',
      { label: 'Add Link…', action: () => linkPop(id, rowAnchor(id, '[data-td="menu"]', sec)), disabled: !editable },
      { label: 'Add Note…', action: () => notePop(id, rowAnchor(id, '[data-td="menu"]', sec)), disabled: !editable },
      { label: 'Add File…', action: () => pickFiles(id), disabled: !editable },
      '-',
      { label: 'Details', action: () => CB.dash.details(ref.ticket), hidden: !ref.ticket || !ticketOf(ref.ticket) },
      { label: 'Open on GitHub', action: () => window.open(ref.pr, '_blank', 'noopener'), hidden: !u.isPR(ref.pr) },
      { label: 'Start as No-Ticket Item…', action: () => CB.dash.newTicketSession('', { mode: 'local', title: t.text }), hidden: !(CB.dash && CB.dash.newTicketSession) || !P.feature('ticketTool') },
      '-',
      { label: 'Move Up', kbd: 'Alt+↑', action: () => move(id, -1, sec), disabled: !editable },
      { label: 'Move Down', kbd: 'Alt+↓', action: () => move(id, 1, sec), disabled: !editable },
      { label: 'Delete', kbd: 'Del', action: () => remove(id, sec), disabled: !editable },
    ]);
  }

  const rowAnchor = (id, sel, sec) => { const row = `.td-task[data-id="${CSS.escape(id)}"]`, scope = secEl(sec); return scope.querySelector(`${row} ${sel}`) || scope.querySelector(row) || st.page.querySelector(row); };

  // work opens the Work on Task dialog for a task (CB.taskWork), or its work when it has some: the
  // no-ticket item's session, or the task space's workspace.
  function work(id) {
    const t = task(id);
    if (!t) return;
    const w = obj(t.work);
    if (w.kind === 'code' && w.key) {
      const r = CB.dash && typeof CB.dash.attach === 'function' ? CB.dash.attach(w.key) : null;
      if (!r || !r.ok) { if (r && r.text) toast(r.text); if (CB.dash && CB.dash.details) CB.dash.details(w.key); }
      return;
    }
    if (w.kind && w.path) { if (CB.ws) CB.ws.open(w.path); return; }
    if (!CB.taskWork || typeof CB.taskWork.open !== 'function') { toast('Work on this needs the task workspaces, which this Workbench does not have'); return; }
    CB.taskWork.open(st.kinds.has(id) ? { ...t, kind: st.kinds.get(id) } : t, taskDay());
  }

  // openPop shows a small popover (cls its own look) below anchor, from its left edge or centred under
  // it (center), inside the page's padding, in the page so that it scrolls with it; Esc or a click
  // outside it and its anchor closes it, the focus going back to where it came from.
  function openPop(anchor, html, label, cls = '', { center = false } = {}) {
    closePop();
    const el = div(`td-pop${cls ? ' ' + cls : ''}`, html);
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-label', label);
    st.page.appendChild(el);
    const pr = st.page.getBoundingClientRect(), ar = (anchor || st.page).getBoundingClientRect(), pad = getComputedStyle(st.page);
    const x = ar.left - pr.left + (center ? (ar.width - el.offsetWidth) / 2 : 0);
    el.style.left = Math.max(parseFloat(pad.paddingLeft) || 0, Math.min(x, st.page.clientWidth - (parseFloat(pad.paddingRight) || 0) - el.offsetWidth)) + 'px';
    el.style.top = (ar.bottom - pr.top + 4) + 'px';
    const back = focusSpot() || (anchor ? { node: anchor, row: anchor.closest('[data-id]') && anchor.closest('[data-id]').dataset.id, sel: anchor.dataset.td ? `[data-td="${anchor.dataset.td}"]` : '' } : null);
    const outside = e => { if (!el.contains(e.target) && !(anchor && anchor.contains(e.target))) closePop(false); };
    setTimeout(() => document.addEventListener('mousedown', outside, true), 0);
    st.pop = { el, back, outside };
    const first = el.querySelector('input, textarea, button');
    if (first) first.focus();
    return el;
  }

  function closePop(giveBack = true) {
    const p = st.pop;
    if (!p) return;
    st.pop = null;
    document.removeEventListener('mousedown', p.outside, true);
    p.el.remove();
    if (p.kind === 'devenv') render();
    if (giveBack && p.back) {
      const target = p.back.node && p.back.node.isConnected ? p.back.node : (p.back.row && st.page.querySelector(`[data-id="${CSS.escape(p.back.row)}"]${p.back.sel ? ' ' + p.back.sel : ''}`)) ||
        (p.back.sel && secEl(p.back.sec).querySelector(p.back.sel)) || null;
      if (target) target.focus({ preventScroll: true });
    }
  }

  // duePop edits a task's deadline (or, with no id, the deadline the next added task takes): a date,
  // an optional time, Clear.
  function duePop(id, anchor) {
    const t = id ? task(id) : null, cur = u.parseDueValue(id ? t && t.due : st.pendingDue) || { date: '', time: '' };
    const d = taskDay() || u.dayKey();
    const el = openPop(anchor, `<div class="td-pop-title">Deadline${t ? `: ${h(clip(t.text, 50))}` : ' of the next task'}</div>` +
      `<div class="td-pop-row"><button class="tbtn" data-td="due-pick" data-key="${h(d)}">Today</button><button class="tbtn" data-td="due-pick" data-key="${h(u.addDays(d, 1))}">Tomorrow</button></div>` +
      `<label class="td-pop-field">Date <input type="date" data-td="due-date" value="${h(cur.date)}"></label>` +
      `<label class="td-pop-field">Time <input type="time" data-td="due-time" value="${h(cur.time)}"><span class="td-dim">optional</span></label>` +
      `<div class="td-pop-btns"><button class="tbtn" data-td="due-clear">Clear</button><span class="spacer"></span><button class="tbtn primary" data-td="due-save">Set</button></div>`, 'Deadline');
    el.dataset.task = id || '';
  }

  function dueValue(el) {
    const date = el.querySelector('[data-td="due-date"]').value, tm = el.querySelector('[data-td="due-time"]').value;
    return date ? date + (tm ? 'T' + tm : '') : '';
  }

  function applyDue(el, due) {
    const id = el.dataset.task;
    closePop();
    if (id) setDue(id, due);
    else { st.pendingDue = due; render(); addInput().focus(); }
  }

  function linkPop(id, anchor) {
    const el = openPop(anchor, `<div class="td-pop-title">Add a link</div><label class="td-pop-field">Address <input type="url" data-td="link-url" placeholder="https://…" spellcheck="false"></label>` +
      `<label class="td-pop-field">Title <input type="text" data-td="link-title" placeholder="optional" spellcheck="false"></label>` +
      `<div class="td-pop-err td-err hidden"></div><div class="td-pop-btns"><span class="spacer"></span><button class="tbtn" data-td="pop-close">Cancel</button><button class="tbtn primary" data-td="link-save">Add</button></div>`, 'Add a link');
    el.dataset.task = id;
  }

  function notePop(id, anchor) {
    const el = openPop(anchor, `<div class="td-pop-title">Add a note</div><textarea data-td="note-text" rows="5" maxlength="${u.NOTE_MAX}" placeholder="The note; its first line is its title" aria-label="The note"></textarea>` +
      `<div class="td-pop-err td-err hidden"></div><div class="td-pop-btns"><span class="td-dim">Cmd+Enter adds</span><span class="spacer"></span><button class="tbtn" data-td="pop-close">Cancel</button><button class="tbtn primary" data-td="note-save">Add</button></div>`, 'Add a note');
    CB.attach?.textarea(el.querySelector('[data-td="note-text"]'), { kind: 'note' });
    el.dataset.task = id;
  }

  function saveLink(el) {
    const url = el.querySelector('[data-td="link-url"]').value.trim(), title = el.querySelector('[data-td="link-title"]').value.trim();
    if (!isHTTP(url)) { const e = el.querySelector('.td-pop-err'); e.textContent = 'An address starts with http:// or https://'; e.classList.remove('hidden'); return; }
    const id = el.dataset.task;
    closePop();
    addResource(id, { kind: 'link', url, ...(title ? { title } : {}) });
  }

  function saveNote(el) {
    const text = el.querySelector('[data-td="note-text"]').value.trim();
    if (!text) { el.querySelector('[data-td="note-text"]').focus(); return; }
    const id = el.dataset.task;
    closePop();
    addResource(id, { kind: 'note', text: text.slice(0, u.NOTE_MAX) });
  }

  function pickFiles(id) {
    const inp = document.createElement('input');
    inp.type = 'file';
    inp.multiple = true;
    inp.addEventListener('change', () => { if (inp.files && inp.files.length) upload(id, inp.files); });
    inp.click();
  }

  // pastTasksPop shows a past day's list, read-only.
  async function pastTasksPop(d, anchor) {
    const el = openPop(anchor, `<div class="td-pop-title">The list of ${h(new Date(u.dayStartAt(d)).toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' }))}</div><div class="td-pop-body"><span class="spin"></span>Loading…</div>`, 'A past day\'s list');
    let tl = st.pastTasks.get(d);
    if (!tl) {
      const r = await request('GET', 'today/tasks?day=' + encodeURIComponent(d)).catch(failed);
      tl = r.ok && r.json && Array.isArray(r.json.items) ? r.json : null;
      if (tl) st.pastTasks.set(d, tl);
      else if (st.pop && st.pop.el === el) { el.querySelector('.td-pop-body').textContent = `Cannot load it: ${said(r)}`; return; }
    }
    if (!st.pop || st.pop.el !== el) return;
    const items = list(tl.items);
    el.querySelector('.td-pop-body').innerHTML = items.length ? `<ul class="td-past">${items.map(i => `<li class="${i.done ? 'done' : ''}"><span class="td-past-mark">${i.done ? '✓' : '○'}</span>${h(i.text)}</li>`).join('')}</ul>` : '<div class="td-dim">Nothing was on it</div>';
  }

  // undoToast tells of a change with Undo for UNDO_FOR ms, which UNDO_KEY does too (undoKey).
  function undoToast(text, onUndo) {
    closeUndo();
    const el = document.createElement('div');
    el.className = 'td-toast';
    el.setAttribute('role', 'status');
    el.setAttribute('data-own-keys', '');
    el.innerHTML = `<span>${h(text)}</span><button type="button" class="td-toast-undo" aria-keyshortcuts="${MAC ? 'Meta+Z' : 'Control+Z'}">Undo (${UNDO_KEY})</button>`;
    document.body.appendChild(el);
    const undo = () => { closeUndo(); onUndo(); };
    el.querySelector('button').addEventListener('click', undo);
    st.undo = { el, undo, timer: setTimeout(closeUndo, UNDO_FOR) };
  }

  // undoKey takes UNDO_KEY while an Undo toast shows, on Today or once its row went (the focus left
  // on the page), but never in a box typed into, where it undoes the typing.
  function undoKey(e) {
    if (!st.undo || !st.shown || e.altKey || e.shiftKey || !(MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey) || e.key.toLowerCase() !== 'z') return;
    const t = e.target;
    if (typing(t) || !(st.page.contains(t) || st.undo.el.contains(t) || t === document.body || t === document.documentElement)) return;
    e.preventDefault();
    e.stopPropagation();
    st.undo.undo();
  }

  function closeUndo() {
    if (!st.undo) return;
    clearTimeout(st.undo.timer);
    st.undo.el.remove();
    st.undo = null;
  }

  // ROWS are the rows a ⋯ belongs to; ROW_CONTROLS the controls of a row its ⋯ lists: its primary,
  // then those waiting hidden.
  const ROWS = '.td-x, .tw-row';
  const ROW_CONTROLS = '.td-hover .td-primary, .tw-hover .td-primary, .td-more > *';
  // controlSig is what a row's control runs and on what (its tag, address and data-*), which a repaint
  // replacing the control keeps.
  const controlSig = x => JSON.stringify([x.tagName, x.getAttribute('href') || '', ...[...x.attributes].filter(a => a.name.startsWith('data-')).map(a => `${a.name}=${a.value}`).sort()]);

  // rowMenu is a row's ⋯ (b: its ⋯, or the row): its primary, then the controls waiting in .td-more,
  // each item clicking its control, so that the board's flows (data-act), the page's (data-td) and
  // links do just what they do on the row. A poll may repaint the row while the menu shows: an item
  // then clicks the control in its place, of the row with the same data-id. From the keyboard the
  // first is selected.
  function rowMenu(b, keyboard = false) {
    const row = b.closest(ROWS);
    if (!row || !CB.menu) return;
    const id = row.dataset.id, sec = secOf(row);
    const successor = sig => {
      const now = secEl(sec).querySelector(`[data-id="${CSS.escape(id)}"]`);
      return now ? [...now.querySelectorAll(ROW_CONTROLS)].find(y => controlSig(y) === sig) || null : null;
    };
    const items = [...row.querySelectorAll(ROW_CONTROLS)].map(x => {
      const sig = controlSig(x);
      const action = () => {
        const c = x.isConnected ? x : successor(sig);
        if (c && !c.disabled) c.click();
        else toast(c ? c.title || 'That is not available now' : 'That row changed meanwhile: open its ⋯ again');
      };
      return { label: x.getAttribute('aria-label') || x.textContent.trim(), disabled: !!x.disabled, action };
    });
    CB.menu.openAt(b, items, keyboard ? { select: 'first' } : {});
  }

  // setOpen opens a row (.td-x) that has more to show, or closes it.
  function setOpen(row, open) {
    const id = row && row.dataset.id;
    if (!id || !row.hasAttribute('aria-expanded') || isOpen(id) === open) return;
    if (open) st.open.add(id); else st.open.delete(id);
    render();
  }

  // copyText puts text on the clipboard, saying so (done) or showing it to copy by hand.
  async function copyText(text, done) {
    let ok = false;
    try { await navigator.clipboard.writeText(text); ok = true; } catch {
      // the Clipboard API needs a secure context: plain http on another host falls back to execCommand
      const back = document.activeElement, ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try { ok = document.execCommand('copy'); } catch { ok = false; }
      ta.remove();
      if (back && back.isConnected && typeof back.focus === 'function') back.focus({ preventScroll: true });
    }
    toast(ok ? done : `Cannot copy to the clipboard: ${text}`, ok ? 2600 : 8000);
  }

  // copyStandup puts the standup on the clipboard as plain text, once yesterday is read; copyDetailed
  // the day in detail (todayutil.detailText).
  function copyStandup() {
    if (st.today) copyText(u.standupText(model().yday.standup), 'Standup copied');
  }
  function copyDetailed() {
    if (st.today) copyText(u.detailText(model().yday, { win: st.today.windows && st.today.windows.yesterday }), 'Detailed day copied');
  }

  // toggleFold opens a fold or closes it, kept in today.opened for the folds of OPENABLE, else in
  // today.collapsed.
  function toggleFold(id) {
    const [name, fallback] = OPENABLE.includes(id) ? [KEEP.opened, []] : [KEEP.collapsed, FOLDED], cur = list(store.get(name, fallback));
    store.set(name, cur.includes(id) ? cur.filter(x => x !== id) : [...cur, id]);
    render();
  }

  async function seed() {
    const m = model(), picks = u.seedPicks(m.open).filter(s => !st.seedOff.has(s.id));
    store.set(KEEP.seeded, taskDay());
    for (const s of picks) await addTask({ text: s.text, ref: s.ref, suggestion: s.id, source: 'suggested' });
    render();
  }

  // ---- wiring

  const CLICKS = {
    settings: () => openSettings(),
    brief: () => brief(false),
    regen: () => brief(true),
    'brief-menu': (d, b) => briefMenu(b),
    'brief-open': () => { const b = st.brief && st.brief.briefing; if (b && CB.agent && CB.agent.open) CB.agent.open(b.conv); },
    'brief-reload': () => loadBriefing(),
    quick: d => ask(d.q),
    'ask-send': () => ask(st.askIn.value, st.askIn),
    today: d => { const add = st.adds.get(d.add); if (add) addTask(add); },
    'row-menu': (d, b) => rowMenu(b),
    open: (d, b) => { const row = b.closest('.td-x'); setOpen(row, !isOpen(row.dataset.id)); },
    check: (d, b) => { const id = rowId(b), t = task(id); if (t) setDone(id, !t.done); },
    edit: (d, b) => startEdit(rowId(b), secOf(b)),
    delete: (d, b) => remove(rowId(b), secOf(b)),
    drop: (d, b) => remove(rowId(b), secOf(b)),
    work: (d, b) => work(rowId(b)),
    'work-open': (d, b) => work(rowId(b)),
    menu: (d, b) => taskMenu(rowId(b), b),
    due: (d, b) => duePop(rowId(b), b),
    res: (d, b) => { const id = rowId(b); if (st.expanded.has(id)) st.expanded.delete(id); else st.expanded.add(id); render(); },
    'res-del': (d, b) => removeResource(rowId(b), d.rid),
    'res-add-link': (d, b) => linkPop(rowId(b), b),
    'res-add-note': (d, b) => notePop(rowId(b), b),
    'res-add-file': (d, b) => pickFiles(rowId(b)),
    'undo-tidy': (d, b) => undoTidy(rowId(b)),
    'add-due': (d, b) => duePop('', b),
    'add-due-clear': () => { st.pendingDue = ''; render(); },
    'due-pick': (d, b) => { const el = b.closest('.td-pop'); el.querySelector('[data-td="due-date"]').value = d.key; applyDue(el, dueValue(el)); },
    'due-save': (d, b) => { const el = b.closest('.td-pop'); applyDue(el, dueValue(el)); },
    'due-clear': (d, b) => applyDue(b.closest('.td-pop'), ''),
    'link-save': (d, b) => saveLink(b.closest('.td-pop')),
    'note-save': (d, b) => saveNote(b.closest('.td-pop')),
    'pop-close': () => closePop(),
    fold: d => toggleFold(d.fold),
    group: d => { if (st.groupsOpen.has(d.fold)) st.groupsOpen.delete(d.fold); else st.groupsOpen.add(d.fold); render(); },
    'sugg-add': d => { const s = model().byId.get(d.sid2); if (s) addTask({ text: s.text, ref: s.ref, suggestion: s.id, source: 'suggested' }); },
    'sugg-hide': d => change(null, { op: 'hide', suggestion: d.sid2 }, 'dismiss it'),
    'sugg-unhide': d => change(null, { op: 'unhide', suggestion: d.sid2 }, 'bring it back'),
    'seed-add': () => seed(),
    'seed-skip': () => { store.set(KEEP.seeded, taskDay()); render(); },
    'inbox-refresh': () => { loadInbox(true); render(); },
    'inbox-retry': () => loadInbox(),
    'tasks-retry': () => loadTasks(),
    'today-retry': () => loadToday(),
    'history-retry': () => loadHistory(),
    'recap-tab': d => { store.set(KEEP.recapTab, d.tab); render(); },
    'copy-standup': () => copyStandup(),
    'copy-detailed': () => copyDetailed(),
    'past-tasks': (d, b) => pastTasksPop(d.key, b),
    'pr-space': d => { if (askSpaceOn()) CB.askSpace.openPR(d.url); },
    'card-open': d => { if (sheetIs(d.q) && !d.at) closeSheet(); else openSheet(d.q, d.at || ''); },
    'card-ask': d => ask(QUESTION[d.q]),
    'focus-card': d => focusCard(d.q),
    'sheet-close': () => closeSheet(),
    'wait-row': d => openSheet('waiting', d.aid),
    period: d => { store.set(KEEP.period, d.p); render(); },
    'aging-order': () => { store.set(KEEP.byLane, store.get(KEEP.byLane, false) !== true); render(); },
    'devenv-pop': (d, b) => { if (devEnvPopOpen()) closePop(); else openDevEnvPop(b); },
    'devenv-release': (d, b) => {
      if (!CB.queue || typeof CB.queue.release !== 'function') { toast('Release… needs the Queue view'); return; }
      const fromPop = !!(st.pop && st.pop.el.contains(b));
      if (fromPop) closePop(false);
      CB.queue.release(d.key, fromPop ? st.chipsEl.querySelector('[data-td="devenv-pop"]') : b);
    },
    'devenv-nudge': () => { const n = model().devEnv.nudge; if (n && n.copy) copyText(n.copy, 'Copied the nudge'); else toast('The nudge is no longer needed'); },
  };
  const rowId = b => { const r = b.closest('.td-task[data-id]'); return r ? r.dataset.id : ''; };

  // CONTROLS are what a click on a row's body leaves to themselves.
  const CONTROLS = 'a, button, input, label, details';

  function wire(page) {
    page.addEventListener('click', e => {
      const b = e.target.closest('[data-td]');
      if (!b || !page.contains(b) || b.disabled || /^(INPUT|TEXTAREA)$/.test(b.tagName)) return;
      const fn = CLICKS[b.dataset.td];
      if (fn) fn(b.dataset, b, e);
    });
    // a click on a row's body opens it: a wait row Who's waiting on me?'s sheet at it, a row of a sheet
    // in place; a click on a card's body closes its sheet. A click on links, buttons and boxes leaves
    // them to themselves, as does one that selected text.
    page.addEventListener('click', e => {
      if (e.target.closest(CONTROLS) || selecting()) return;
      const wait = e.target.closest('.tw-row[data-at]');
      if (wait) { openSheet('waiting', wait.dataset.at); return; }
      const row = e.target.closest('.td-x');
      if (row) { setOpen(row, !isOpen(row.dataset.id)); return; }
      const c = e.target.closest('.tq-card');
      if (c && sheetIs(c.dataset.q) && !e.target.closest('.tq-task, .tq-dot')) closeSheet();
    });
    page.addEventListener('change', e => {
      const t = e.target;
      if (t.dataset.td === 'seed-pick') {
        if (t.checked) st.seedOff.delete(t.dataset.sid2); else st.seedOff.add(t.dataset.sid2);
        render();
      }
    });
    page.addEventListener('dblclick', e => {
      const row = e.target.closest('.td-task[data-id]');
      if (!row || row.classList.contains('done') || row.classList.contains('editing') || e.target.closest('button, a, input, details, .td-res')) return;
      getSelection().removeAllRanges();
      startEdit(row.dataset.id, secOf(row));
    });
    page.addEventListener('keydown', onKey);
    page.addEventListener('mousedown', e => {
      // the quick questions keep the keyboard in the Ask box, whose focus shows them
      if (e.target.closest('.tq-asklist')) e.preventDefault();
      st.pointerDown = true;
    });
    // the grid's tab stop follows the keyboard among the cards, and goes back to the first once the
    // keyboard leaves the grid: the cards' own controls are tab stops too, so Tab from above reaches
    // the first card before any of them
    page.addEventListener('focusout', e => {
      if (st.gridEl.contains(e.target) && !st.gridEl.contains(e.relatedTarget)) setGridAt(CARDS[0][0]);
    });
    page.addEventListener('focusin', e => {
      const c = e.target.closest('.tq-card');
      if (c && st.gridAt !== c.dataset.q) setGridAt(c.dataset.q);
      const w = e.target.closest('.tw-row[tabindex]');
      if (w) {
        st.waitAt = w.dataset.id;
        for (const r of w.parentElement.querySelectorAll('.tw-row[tabindex]')) r.tabIndex = r === w ? 0 : -1;
      }
    });
    page.addEventListener('dragover', e => {
      const row = e.target.closest('.td-task[data-id]:not(.done)');
      if (!row || !canEdit() || !e.dataTransfer || ![...e.dataTransfer.types].includes('Files')) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
      for (const r of page.querySelectorAll('.td-task.drop')) if (r !== row) r.classList.remove('drop');
      row.classList.add('drop');
    });
    page.addEventListener('dragleave', e => { const row = e.target.closest('.td-task.drop'); if (row && !row.contains(e.relatedTarget)) row.classList.remove('drop'); });
    page.addEventListener('drop', e => {
      const row = e.target.closest('.td-task[data-id]:not(.done)');
      for (const r of page.querySelectorAll('.td-task.drop')) r.classList.remove('drop');
      if (!row || !e.dataTransfer || !e.dataTransfer.files.length || !canEdit()) return;
      e.preventDefault();
      upload(row.dataset.id, e.dataTransfer.files);
    });
  }

  // gridKey takes the keys of a focused card, the grid's one tab stop: ←/→ the card before or after,
  // ↑/↓ the one above or below as the grid lays them out, Home/End the first and the last; Enter or
  // Space opens its detail.
  function gridKey(e, cardEl) {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const cards = [...st.gridEl.children], at = cards.indexOf(cardEl), cols = getComputedStyle(st.gridEl).gridTemplateColumns.split(' ').filter(Boolean).length || 1;
    const to = { ArrowLeft: at - 1, ArrowRight: at + 1, ArrowUp: at - cols, ArrowDown: at + cols, Home: 0, End: cards.length - 1 }[e.key];
    if (to !== undefined) {
      e.preventDefault();
      e.stopPropagation();
      if (cards[to]) focusCard(cards[to].dataset.q);
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      e.stopPropagation();
      openSheet(cardEl.dataset.q);
    }
  }

  // rowKey takes the keys of a focused row of Who's waiting on me? (.tw-row) or of a sheet (.td-x): ↑/↓
  // (Home/End) go to the row before or after in its card or sheet (the first, the last), Enter does
  // its primary (a PR block, or a row with none, opens), Space or → open it (a wait row the sheet at
  // it), ← or Esc close it (Esc on a closed row goes on: in a sheet it closes the sheet), Shift+F10
  // its ⋯, and + adds it to today's list, or says why not.
  function rowKey(e, row) {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const stop = () => { e.preventDefault(); e.stopPropagation(); }, k = e.key, id = row.dataset.id, wait = row.classList.contains('tw-row');
    const openWait = () => openSheet('waiting', row.dataset.at || '');
    if (k === 'ArrowUp' || k === 'ArrowDown' || k === 'Home' || k === 'End') {
      stop();
      const rows = [...secEl(secOf(row)).querySelectorAll(wait ? '.tw-row[tabindex]' : '.td-x')], at = rows.indexOf(row);
      const to = k === 'Home' ? rows[0] : k === 'End' ? rows[rows.length - 1] : rows[at + (k === 'ArrowUp' ? -1 : 1)];
      if (to) to.focus();
    } else if (k === 'Enter') {
      stop();
      const primary = row.classList.contains('td-pblock') ? null : row.querySelector('.td-hover .td-primary, .tw-hover .td-primary');
      if (primary) primary.click();
      else if (wait) openWait();
      else setOpen(row, row.classList.contains('td-pblock') ? !isOpen(id) : true);
    } else if (k === ' ' || k === 'ArrowRight') { stop(); if (wait) openWait(); else setOpen(row, true); }
    else if (!wait && (k === 'ArrowLeft' || (k === 'Escape' && isOpen(id)))) { stop(); setOpen(row, false); }
    else if (k === 'ContextMenu' || (e.shiftKey && k === 'F10')) { stop(); rowMenu(row.querySelector('[data-td="row-menu"]') || row, true); }
    else if (k === '+') {
      const add = row.querySelector('.td-more [data-td="today"]');
      if (!add) return;
      stop();
      if (add.disabled) toast(add.title); else add.click();
    }
  }

  // radioKey moves a radio group's choice with ←/→ (Home/End): How am I doing?'s period, the Standup
  // and Activity tabs; the choice taken, in the same part of the page (the repaint replaces the
  // group), has the keyboard.
  function radioKey(e, t, ids, current, take, sel) {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return false;
    e.preventDefault();
    e.stopPropagation();
    const i = ids.indexOf(current), next = e.key === 'Home' ? 0 : e.key === 'End' ? ids.length - 1 : (i + (e.key === 'ArrowRight' ? 1 : -1) + ids.length) % ids.length;
    const scope = t.closest('[data-sec]') || st.page;
    take(ids[next]);
    render();
    const to = scope.querySelector(sel(ids[next]));
    if (to) to.focus();
    return true;
  }

  // onKey takes the page's keys: Add a task and Ask (Enter, Esc), the edit bar (Enter saves, Esc
  // cancels), popovers, the period and the tabs, a focused card (gridKey), a focused row (rowKey), a
  // focused task (Space checks it, Enter edits it, Alt+↑/↓ moves it, Del deletes it, ↑/↓ go between
  // tasks, Shift+F10 its menu); Esc left over closes the sheet. Esc in them stops there.
  function onKey(e) {
    const t = e.target, td = t.dataset ? t.dataset.td : '';
    if (e.isComposing || e.keyCode === 229) return;
    const stop = () => { e.preventDefault(); e.stopPropagation(); };
    if (st.pop && st.pop.el.contains(t)) {
      if (e.key === 'Escape') { stop(); closePop(); }
      else if (e.key === 'Enter' && (td !== 'note-text' || e.metaKey || e.ctrlKey)) {
        stop();
        const save = st.pop.el.querySelector('[data-td="due-save"], [data-td="link-save"], [data-td="note-save"]');
        if (save && t.tagName !== 'BUTTON') save.click(); else if (t.tagName === 'BUTTON') t.click();
      }
      return;
    }
    if (td === 'add-input') {
      if (e.key === 'Enter') { stop(); addTyped(t); }
      else if (e.key === 'Escape') { stop(); if (t.value) t.value = ''; else if (st.sheetEl.contains(t)) closeSheet(); else t.blur(); }
      return;
    }
    if (td === 'edit-input') {
      if (e.key === 'Enter') { stop(); saveEdit(t.value); }
      else if (e.key === 'Escape') { stop(); cancelEdit(); }
      return;
    }
    if (td === 'ask-input') {
      if (e.key === 'Enter') { stop(); ask(t.value, t); }
      else if (e.key === 'Escape') { stop(); if (t.value) t.value = ''; else t.blur(); }
      return;
    }
    if (td === 'period' && radioKey(e, t, PERIODS.map(([id]) => id), period(), p => store.set(KEEP.period, p), p => `[data-td="period"][data-p="${p}"]`)) return;
    if (td === 'recap-tab' && radioKey(e, t, RECAP_TABS.map(([id]) => id), recapTab(), tab => store.set(KEEP.recapTab, tab), tab => `[data-td="recap-tab"][data-tab="${tab}"]`)) return;
    if (t.classList && t.classList.contains('tq-card')) { gridKey(e, t); return; }
    if (t.classList && (t.classList.contains('td-x') || t.classList.contains('tw-row'))) rowKey(e, t);
    else if (t.classList && t.classList.contains('td-task') && t.dataset.id) taskKey(e, t);
    if (e.key === 'Escape' && !e.defaultPrevented && st.sheet) { stop(); closeSheet(); }
  }

  // taskKey takes the keys of a focused task, on the list's card or in its sheet.
  function taskKey(e, row) {
    const id = row.dataset.id, mods = e.ctrlKey || e.metaKey, sec = secOf(row);
    const stop = () => { e.preventDefault(); e.stopPropagation(); };
    if (e.key === ' ' && !mods && !e.altKey) { stop(); if (canEdit()) setDone(id, !row.classList.contains('done')); }
    else if (e.key === 'Enter' && !mods && !e.altKey) { stop(); startEdit(id, sec); }
    else if (e.altKey && !mods && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) { stop(); if (canEdit()) move(id, e.key === 'ArrowUp' ? -1 : 1, sec); }
    else if (!e.altKey && !mods && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      stop();
      const rows = [...secEl(sec).querySelectorAll('.td-task[data-id]:not(.editing)')], i = rows.indexOf(row), n = rows[i + (e.key === 'ArrowUp' ? -1 : 1)];
      if (n) n.focus();
    } else if ((e.key === 'Delete' || e.key === 'Backspace') && !mods && !e.altKey) { stop(); if (canEdit()) remove(id, sec); }
    else if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) { stop(); taskMenu(id, row.querySelector('[data-td="menu"]') || row); }
  }

  // N focuses Add a task (the list sheet's while it shows) and / the Ask box, anywhere on Today but
  // while typing, in the drawer or the session panel, an open menu or a dialog. Another card's sheet,
  // or a popover, which would cover the box, closes first.
  function onDashKey(e) {
    if (!st.shown || e.defaultPrevented || e.ctrlKey || e.altKey || e.metaKey || typing(e.target)) return;
    if ((e.target.closest && e.target.closest('.dd')) || document.querySelector('.modal') || (CB.menu && CB.menu.isOpen && CB.menu.isOpen())) return;
    const inp = e.key === 'n' || e.key === 'N' ? st.parts.list && addInput() : e.key === '/' ? st.askIn : null;
    if (!inp || inp.disabled || !inp.getClientRects().length) return;
    e.preventDefault();
    closePop(false);
    if (st.sheet && !(inp === addInput() && sheetIs('list'))) closeSheet(false);
    inp.focus();
  }

  // hiddenInboxDue reports whether the inbox is to be read while Today is hidden, so that the badge on
  // its tab counts what your PRs need: only while the Dashboard shows on a visible page, at once on
  // the first poll, then every INBOX_HIDDEN_EVERY, or after INBOX_BUSY while the read answered that
  // GitHub was being read for it.
  function hiddenInboxDue() {
    if (document.hidden || st.inboxOff || st.inflight.inbox || !(CB.dash && typeof CB.dash.visible === 'function' && CB.dash.visible())) return false;
    return Date.now() - st.inboxAt >= (st.inbox && st.inbox.refreshing ? INBOX_BUSY : INBOX_HIDDEN_EVERY);
  }

  // followDashboard keeps the badge current on every poll, and while Today shows repaints from it
  // and reads the inbox again once a refresh finished; while Today is hidden it reads the inbox when
  // hiddenInboxDue says so.
  function followDashboard(detail) {
    badge();
    if (!st.shown && hiddenInboxDue()) loadInbox();
    const data = (detail && detail.data) || dashData(), fin = (data && data.refresh && data.refresh.finishedAt) || '';
    if (st.refreshAt !== null && fin && fin !== st.refreshAt && st.shown) loadInbox();
    st.refreshAt = fin;
    if (st.shown) render(); else sync();
  }

  CB.on('dash-view', () => sync());
  CB.on('dash', () => sync());
  CB.on('dashboard', followDashboard);
  CB.on('profile', () => { if (st.shown) { loadInbox(); render(); } });
  CB.on('today-changed', () => { if (st.shown) loadTasks(); });
  // The Agent tab or the PRs tab's Ready for review changed a pull request, or may have where Ready for
  // review got no answer, and the server reads GitHub for the inbox again
  CB.on('github-changed', () => { if (st.shown) loadInbox(); });
  CB.on('agent-turn', d => { if (d && d.kind === 'briefing') loadBriefing(); });
  addEventListener('focus', () => { if (active()) { armAuto(); refresh(); } });
  document.addEventListener('visibilitychange', () => { if (active()) { armAuto(); refresh(); } });
  addEventListener('mouseup', () => {
    if (!st.pointerDown) return;
    st.pointerDown = false;
    if (st.stale) setTimeout(render, 0);
  });
  document.addEventListener('selectionchange', () => { if (st.stale && !selecting()) render(); });
  document.addEventListener('keydown', undoKey);
  addEventListener('DOMContentLoaded', () => {
    const dash = document.getElementById('dash');
    if (dash) dash.addEventListener('keydown', onDashKey);
    sync();
  });
  CB.help.push(['N / /', 'Today: add a task / ask the overseer'], ['←→↑↓ / Enter', "Today, between the cards / open a card's detail"],
    ['Space / Enter / Alt+↑↓ / Del', 'On a task of Today: check / edit / move / delete'],
    ['Enter / Space / ↑↓ / Shift+F10 / +', "Today, on a row of Who's waiting on me? or a card's detail: act / open / move / menu / add to today's list"],
    [UNDO_KEY, 'Today: undo the task just deleted, while its toast shows']);

  window.CB.today = {
    // day is the logical day of the last GET /api/today, null before one answered
    day,
    // context is the Today page as the overseer reads it with each question (todayutil.agentContext):
    // the cards' answers too, from the day's briefing, the history of How am I doing?'s period and
    // the day's lock of the dev env; '' before there is anything to read
    context: ({ max = u.CONTEXT_MAX } = {}) => u.agentContext({ now: Date.now(), data: dashData(), today: st.today, inbox: st.inbox, tasks: st.tasks,
      spend: st.brief ? st.brief.spend || null : null, briefing: st.brief ? st.brief.briefing || null : null, history: st.history, period: period() }, { max }),
    // refresh reads what Today shows again
    refresh: () => refresh(),
    // task is a task of today's list by id, null for none
    task,
  };
})();
