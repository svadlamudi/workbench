'use strict';
// agent.js: the right panel's Agent tab: conversations with Claude Code or Codex (agent.go), beside
// the dashboard's Board about the board, beside its Today about the day (the overseer, the today
// scope), and beside a workspace's editor about that workspace. Each scope (the board, Today, or a
// workspace's project) has its own chats, several at once, picked in the panel's header
// (#rpAgentBar). A chat's agent is picked as it starts, in one place (the + menu), and stays,
// each agent keeping its own conversation; its model and effort may change on any turn (the
// composer's pickers). A question starts a turn (POST /api/agent/ask) whose answer streams in (GET
// /api/agent/stream) with what the agent reads as it goes; a workspace's question takes along what
// its editor shows, or the change of a review tab it is asked about (CB.agent.askAbout), and Today's
// the page as the user sees it (CB.today.context()). Images pasted or dropped on the tab wait as
// chips above the composer (CB.attach.tray), downscaled and uploaded at once, and go with the next
// question as its images, or as the question alone, which its bubble shows as thumbnails. The day's
// briefing (CB.agent.brief, POST /api/agent/briefing) is a today chat of its own. The actions the
// agent proposes in cb-action blocks show as cards (agentutil.js) that apply them through the
// board's own flows (CB.dash), today's list or the editor once the user says so; beside the board,
// Today and a workspace but a task space, its writes to Jira and GitHub preview the Markdown they
// post, name what they set as Jira and GitHub name it (GET /api/jira/names, /api/github/target, which
// a workspace's card asks with its chat, as Workbench writes to that workspace's repos alone from it),
// and go through Workbench's routes (POST /api/jira/…, /api/github/…?conv=&ref=), which apply each card
// once, whichever tab asks, and record how it went themselves, Applying… meanwhile in every tab. A
// proposal the page refuses shows as a card saying why, which the agent is told with the next
// question. What applying did goes
// back to the conversation (POST /api/agent/applied, but for a write's), which tells the agent on the
// next turn. Each answer says what it cost. A question's chat (kind question, which Ask a question starts, askspace.js) reads
// and explains only: it proposes nothing, and each of its answers offers Walkthrough, a tour of the
// code it is about (CB.walk.answer). Code an answer links, [name](path:42) as a walkthrough's answer
// links it, or names, path:42, opens in the editor. A reload or a crash finds the chat shown in each
// scope (agent.open in localStorage), each chat's draft and scroll (agent.views), and an answer
// still streaming follows on. It emits cb:agent-turn as a turn it followed ends, cb:today-changed
// once a card added to today's list, and cb:jira-changed {keys, created} or cb:github-changed {url,
// repo} once a write went through, for the page to read again what it changed. CB.agent is the API.

(() => {
  const FOLLOW = 24;      // px from the bottom within which the messages follow what is added
  const INPUT_MAX = 180;  // px the composer grows to
  const GIVE_UP = 10;     // failed reconnects in a row after which a turn counts as lost
  const KEEP_DELAY = 300; // ms after typing or scrolling that the draft or the scroll is kept
  const PROJECT_WAIT = 30000; // ms a new chat waits for its workspace to become a project (discovery runs every 10 s)
  const PREVIEW_FOLD = 12;    // em of a write's preview shown before Show all, as agent.css folds it
  const BOARD = 'board', TODAY = 'today'; // the scopes of no workspace (agentutil.FIXED), named as the Dashboard's views are, and the panel's place beside it (CB.rp.place())
  const DAY = /^\d{4}-\d{2}-\d{2}$/;
  const LOST = 'No answer came: Workbench restarted, or the turn ended over 10 minutes ago.';
  const OFF = 'The agent is off: Workbench listens beyond loopback and allow_remote_terminals is off.';
  const NO_PROJECT = 'This workspace is no project yet: the agent can read it once its ticket session created it.';
  const svg = (body, size = 14) => `<svg viewBox="0 0 16 16" width="${size}" height="${size}">${body}</svg>`;
  const line = (d, size) => svg(`<path d="${d}" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/>`, size);
  const SPARK = '<path d="M7 1.8l1.25 3.45L11.7 6.5 8.25 7.75 7 11.2 5.75 7.75 2.3 6.5l3.45-1.25z" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/>' +
    '<path d="M12.2 10.2l.55 1.45 1.45.55-1.45.55-.55 1.45-.55-1.45-1.45-.55 1.45-.55z" fill="currentColor"/>';
  const ICON = {
    plus: line('M8 3v10M3 8h10', 13),
    clip: line('M11.5 7.2l-4 4a2.1 2.1 0 01-3-3l4.6-4.6a1.4 1.4 0 012 2L6.6 10.1', 13),
    x: line('M4 4l8 8M12 4l-8 8', 11),
    send: line('M8 13V3.5M3.8 7.5L8 3.3l4.2 4.2', 14),
    stop: svg('<rect x="4" y="4" width="8" height="8" rx="1.5" fill="currentColor"/>', 12),
    ok: line('M3.5 8.4l3 3 6-6.6', 12),
    warn: svg('<path d="M8 2l6.5 11.5h-13z" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/><path d="M8 6.5v3.2M8 11.4v.1" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>', 12),
    file: line('M4 1.5h5l3 3v10H4zM9 1.5v3h3', 12),
    change: line('M8 2.5v6M5 5.5h6M5 12.5h6', 12),
    // a chat that only reads (a lock), and one with full access, which edits (a pencil): two
    // shapes, so that the state reads without its word (Z7-19)
    lock: line('M5 7.5V5.5a3 3 0 016 0v2M3.5 7.5h9v6h-9z', 12),
    edit: line('M10.5 2.5l3 3-7.5 7.5H3v-3zM9 4l3 3', 12),
    // the right strip's Walkthrough: a path between two stops
    walk: svg('<circle cx="3.5" cy="12.5" r="1.8" fill="none" stroke="currentColor" stroke-width="1.2"/><circle cx="12.5" cy="3.5" r="1.8" fill="none" stroke="currentColor" stroke-width="1.2"/>' +
      '<path d="M5.2 12.5h4.3a2.5 2.5 0 000-5h-3a2.5 2.5 0 010-5h4.3" fill="none" stroke="currentColor" stroke-width="1.2"/>', 12),
    // what a write made, in Jira or on GitHub, in a new tab
    out: line('M9.5 2.5h4v4M13.5 2.5L8 8M11.5 9.5v4h-9v-9h4', 11),
  };
  // A pull request: two commits and the branch merging.
  const PR_MARK = svg('<g fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><circle cx="4.5" cy="3.5" r="1.5"/><circle cx="4.5" cy="12.5" r="1.5"/>' +
    '<circle cx="11.5" cy="12.5" r="1.5"/><path d="M4.5 5v6M11.5 11V6.5a2 2 0 00-2-2H7.5M9 3l-1.5 1.5L9 6"/></g>');
  const COMMENT_MARK = line('M2 2.5h12v8H7l-3 3v-3H2z');
  const EDIT_MARK = line('M3 13l.7-2.8 6.8-6.8 2.1 2.1-6.8 6.8zM9.2 4.6l2.1 2.1');
  // Each agent's mark, colored by agent.css.
  const MARK = {
    claude: svg('<path d="M8 1.6v12.8M1.6 8h12.8M3.5 3.5l9 9M12.5 3.5l-9 9" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/>', 12),
    codex: svg('<path d="M8 1.6l5.5 3.2v6.4L8 14.4l-5.5-3.2V4.8z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M6.1 6.3L7.9 8l-1.8 1.7M8.7 10h1.5" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/>', 12),
  };
  const mark = agent => `<span class="ag-mark" data-agent="${agentutil.agentOf(agent)}">${MARK[agentutil.agentOf(agent)]}</span>`;
  // What a card of each action shows by its title.
  const ACTION_ICON = {
    start_ticket: line('M5 3.5v9l7-4.5z'),
    start_no_ticket: line('M4 1.5h5l3 3v10H4zM8 7.5v4.5M5.75 9.75h4.5'),
    set_status: line('M2.5 8h10M9 4.5L12.5 8 9 11.5'),
    refresh: line('M13 8a5 5 0 11-1.5-3.6M13 2.5v3h-3'),
    clean_up: line('M3 13.5h10M5 13.5l1-5h4l1 5M7 8.5v-6h2v6'),
    archive: line('M2.5 3h11v3h-11zM3.5 6v7.5h9V6M6.5 9h3'),
    open_ticket: line('M3 2.5h10v11H3zM5.5 6h5M5.5 8.5h5M5.5 11h3'),
    attach: line('M1.5 2.5h13v11h-13zM4.5 6l2 2-2 2M8.5 10.5h3'),
    prefill_new_session: line('M3 13l.7-2.8 6.8-6.8 2.1 2.1-6.8 6.8zM9.2 4.6l2.1 2.1'),
    open_file: line('M4 1.5h5l3 3v10H4zM9 1.5v3h3M6 8.5h4M6 11h4'),
    open_review: line('M8 2.5v6M5 5.5h6M5 12.5h6'),
    add_task: line('M3 4.5l1.2 1.2L6.5 3.4M8.5 4.5h5M3 10.5h3.5M8.5 10.5h5M11 8v5'),
    task_done: line('M2.5 2.5h11v11h-11zM5 8.2l2 2 4-4.4'),
    open_pr: line('M9.5 2.5h4v4M13.5 2.5L8 8M11.5 9.5v4h-9v-9h4'),
    nudge_session: line('M1.5 2.5h13v11h-13zM4.5 6l2 2-2 2M8.5 10.5h3'),
    show_on_board: line('M2 2.5h12v11H2zM6 2.5v11M10 2.5v11'),
    jira_create: line('M2.5 2.5h11v11h-11zM8 5.2v5.6M5.2 8h5.6'),
    jira_update: EDIT_MARK,
    jira_transition: line('M2.5 8h10M9 4.5L12.5 8 9 11.5'),
    jira_comment: COMMENT_MARK,
    jira_link: line('M6.8 9.2l2.4-2.4M7.4 4.6l1-1a2.6 2.6 0 013.7 3.7l-1 1M8.6 11.4l-1 1a2.6 2.6 0 01-3.7-3.7l1-1'),
    gh_pr_comment: COMMENT_MARK,
    gh_pr_ready: PR_MARK,
    gh_pr_reviewers: line('M8 7.5a2.5 2.5 0 100-5 2.5 2.5 0 000 5zM3 13.5c.6-2.6 2.6-4 5-4s4.4 1.4 5 4'),
    gh_pr_edit: EDIT_MARK,
    gh_run_rerun: line('M13 8a5 5 0 11-1.5-3.6M13 2.5v3h-3'),
    gh_pr_review: line('M1.5 8s2.4-4.5 6.5-4.5S14.5 8 14.5 8s-2.4 4.5-6.5 4.5S1.5 8 1.5 8zM8 9.8a1.8 1.8 0 100-3.6 1.8 1.8 0 000 3.6z'),
  };

  let barEl = null, paneEl = null, msgsEl = null, inputEl = null, sendEl = null, hintEl = null, ctxEl = null, agentEl = null, modelEl = null, effortEl = null, accessEl = null, fileEl = null;
  let tray = null;  // the composer's images (CB.attach.tray), the list of what it belongs to (holder().images)
  let off = '';     // why the agent cannot be used on this server
  let scope = null; // the scope shown: 'board', 'today', a workspace's project id, or '' for a workspace that is no project yet
  let renaming = false, frame = 0, menuFirst = null, scrollTimer = 0, lastChips = [];
  let pendingDraft = null; // {key, text, timer}: a draft to keep once the typing paused
  let wholePh = '', phProbe = null; // the composer's placeholder as said, and the span that measures it (fitPlaceholder)
  let defaults = wtutil.modelDefaults(null); // GET /api/agent/models: the model each agent's default runs
  let defaultsAsked = false;
  const places = new Map();   // scope → its chats (see place)
  const convs = new Map();    // id → conversation (see conv), of every scope
  const busy = new Set();     // <conversation>:<ref> of the proposals being applied
  const segCache = new Map(); // <conversation>:<message id> → {text, key, taskSpace, segs}: a kept answer's parts
  const briefs = new Map();   // day → the call finding or starting that day's briefing, which callers meanwhile share
  const reads = new Map();    // what the cards of writes read, by its query (readOf): {value, error, pending, at}
  const unfolded = new Set(); // <conversation>:<ref> of the cards whose long preview shows whole
  const lost = new Map();     // <conversation>:<ref> → what a card says of its write while the outcome is not known (NO_ANSWER)
  const polls = new Map();    // conversation → the timer reading it again while a write of it runs elsewhere
  const READ_RETRY = 15000;   // ms after which a failed read of a card's is tried again
  const APPLY_POLL = 2500;    // ms between the reads of a conversation while a write of it runs elsewhere
  const APPLIED_MAX = 20;     // outcomes a question takes, as agent.go takes them (agentMaxApplied)
  let views = agentutil.cleanViews(store.get('agent.views', {}));
  const openChats = agentutil.openOf(store.get('agent.open', {})); // scope → the chat shown there

  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const atEnd = el => el.scrollHeight - el.scrollTop - el.clientHeight < FOLLOW;
  const tilde = s => String(s || '').replace(/(^|[\s'"=])\/(?:Users|home)\/[^/\s]+/g, '$1~');
  const when = at => paneutil.stamp(at);
  const shown = () => !!(CB.rp && CB.rp.visible() && CB.rp.active() === 'agent');
  const menuShown = () => !$('#menu').classList.contains('hidden');
  const ourMenu = () => !!menuFirst && menuShown() && $('#menu').firstElementChild === menuFirst;
  const boardData = () => (CB.dash && typeof CB.dash.data === 'function' ? CB.dash.data() : null);
  const known = () => agentutil.knownKeys(boardData());
  // fixed reports a scope of no workspace: the board's or Today's.
  const fixed = s => agentutil.FIXED.includes(s);
  // linkedKeys are the ticket keys a conversation's answers link to their details: beside the board
  // those the board knows, in a workspace its own ticket's (dashutil.workspaceTicket), whose Ticket
  // tab shows them.
  function linkedKeys(c) {
    if (!c) return new Set();
    if (fixed(c.scope)) return known();
    const ask = CB.ws && typeof CB.ws.askSpace === 'function' ? CB.ws.askSpace(c.root) : null, key = dashutil.workspaceTicket(boardData(), c.root, ask);
    return new Set(key ? [key] : []);
  }
  // dashView is the view the dashboard shows, Today or the Board (CB.dash.view), the Board where it
  // cannot say.
  const dashView = () => (CB.dash && typeof CB.dash.view === 'function' && CB.dash.view() === TODAY ? TODAY : BOARD);
  const labelOf = h => agentutil.agentLabel(h && h.agent);
  // attachPrefix is the attachments folder, whose images an answer shows once it is known.
  const attachPrefix = () => (CB.attach ? CB.attach.prefix() : '');
  const uploading = () => !!tray && tray.busy();
  // withImages reports whether the composer holds uploaded images, which make a question without text.
  const withImages = () => !!tray && tray.ready().length > 0;
  // defaultModel is the model a chat of agent runs on its default: agent_model or codex_model, else
  // what the agent's config sets (codex's config.toml), '' when unknown.
  const defaultModel = agent => { const d = defaults[agentutil.agentOf(agent)]; return d.agent || d.own; };
  // modelText names the model of what the composer belongs to: "Opus 5.5", "Default (gpt-6-astra)".
  const modelText = h => agentutil.modelLabel(h.agent, h.model, defaultModel(h.agent));

  // setHTML replaces an element's content only when it changed, so redraws never swap a button out
  // from under a click.
  const drawn = new WeakMap();
  // swapIcon cross-fades a button's icon (Send ⇄ Stop, MO-flows-2): a still copy of the old one fades
  // out where it was as the new one fades in; the button works at once. Its first draw only sets it.
  function swapIcon(el, html) {
    if (drawn.get(el) === html) return;
    const old = drawn.has(el) && el.querySelector(':scope > :not(.mo-copy)'), M = old && CB.motion && !CB.motion.reduced() ? CB.motion : null;
    if (!M) { setHTML(el, html); return; }
    const t = document.createElement('template');
    t.innerHTML = html;
    const now = [...t.content.childNodes];
    M.dismiss(old, { dy: 0, drop: [] });
    for (const n of el.querySelectorAll(':scope > :not(.mo-copy)')) n.remove();
    el.prepend(...now);
    drawn.set(el, html);
    for (const n of now) if (n.nodeType === 1) M.enter(n, { grow: false, dy: 0 });
  }
  function setHTML(el, html) {
    if (drawn.get(el) === html) return;
    el.innerHTML = html;
    drawn.set(el, html);
  }

  function div(cls, html) {
    const el = document.createElement('div');
    el.className = cls;
    if (html) el.innerHTML = html;
    return el;
  }

  // ---- requests

  // request sends a call as JSON: {ok, status, json, text}, json null for a plain message. A 401
  // goes to the login page as api() does.
  async function request(method, path, body) {
    const opts = { method, headers: {} };
    if (body !== undefined) { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
    const res = await fetch('/api/' + path, opts);
    if (res.status === 401) { location.href = '/login.html' + location.hash; throw new Error('unauthorized'); }
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* a plain message */ }
    return { ok: res.ok, status: res.status, json, text: text.trim() || res.statusText };
  }
  const failed = err => ({ ok: false, status: 0, json: null, text: err.message });

  // ---- scopes

  // scopeNow is where the tab is: beside the dashboard 'today' while it shows Today, else 'board';
  // beside the editor the workspace's project id, '' for a workspace that is no project yet.
  function scopeNow() {
    if (!CB.rp || CB.rp.place() === BOARD) return dashView();
    const ws = CB.ws && CB.ws.active();
    return ws ? ws.pid || '' : S.pid || '';
  }

  // workspace is the workspace of the scope shown: {pid, root, key, name}, its ticket's key when the
  // board has one; null beside the dashboard.
  function workspace() {
    if (!scope || fixed(scope)) return null;
    const p = S.projects.find(x => x.id === scope), ws = CB.ws && CB.ws.active();
    const root = (p && p.path) || (ws && ws.pid === scope ? ws.path : '');
    const key = agentutil.workspaceKey(boardData(), root);
    return { pid: scope, root, key, name: key || (p && p.name) || basename(root) };
  }

  // place is a scope's state: its chats (GET /api/agent/sessions?scope=, the one updated last
  // first), whether they loaded, the chat shown ('' for the new chat) and the new chat (blank), which
  // its first question makes: the question on its way ({text, images}), why it did not go (with the
  // question to send again, failed), its draft and images, agent, model, effort, whether it only reads
  // (readOnly), the change it is about (attach, see askAbout) and its kind, question for one Ask a
  // Question starts (startChat).
  function place(id) {
    let p = places.get(id);
    if (!p) {
      const kept = views[agentutil.newKey(id)] || {};
      const agent = agentutil.agentOf(kept.agent || store.get('agent.agent', 'claude'));
      p = { id, list: [], listing: null, started: false, ready: false, openId: '',
        blank: { draft: kept.draft || '', asking: null, error: '', failed: null, images: [], agent,
          model: kept.agent === agent ? agentutil.modelOf(kept.model) : '', effort: agentutil.effortOf(agent, kept.effort),
          readOnly: kept.readOnly === true, attach: null, kind: '' } };
      places.set(id, p);
    }
    return p;
  }
  const here = () => (scope ? place(scope) : null);
  const current = () => { const p = here(); return (p && p.openId && convs.get(p.openId)) || null; };
  // holder is what the composer belongs to: the chat shown, or the scope's new chat.
  const holder = () => current() || (here() ? here().blank : null);
  // viewKey names the composer's chat among the views.
  const viewKey = () => { const c = current(); return c ? c.id : here() ? agentutil.newKey(here().id) : ''; };
  // actx is what checking and wording a conversation's proposals needs to know of its scope
  // (agentutil): whether jira_team is set (the board's jiraTeam), what the page read of what a write to
  // GitHub writes to (targetOf, a workspace's asked with its chat) and of the names a write to Jira
  // shows (namesOf); and in a workspace, its directory, its ticket, whether it is a task space
  // (CB.ws.isTask), what names a task of today's list there (taskName), and whether the chat is a
  // question's, which proposes nothing.
  const actx = c => (fixed(c.scope) ? { scope: c.scope, jiraTeam: jiraTeam(), targetOf, namesOf }
    : { scope: c.scope, root: c.root, key: agentutil.workspaceKey(boardData(), c.root), taskSpace: !!(CB.ws && typeof CB.ws.isTask === 'function' && CB.ws.isTask(c.root)),
      taskName: id => taskName(c.root, id), question: c.kind === agentutil.QUESTION, jiraTeam: jiraTeam(), targetOf: (repo, number) => targetOf(repo, number, c), namesOf });
  // jiraTeam says whether jira_team is set, as the board says; undefined before it loaded.
  const jiraTeam = () => { const d = boardData(); return d ? d.jiraTeam === true : undefined; };

  // readOf is what the page read for the cards of writes by path, a GET of Workbench's, which it reads
  // the first time a card asks and again a while after a read failed: {pending: true} meanwhile,
  // {error} for a failed read, else its answer. The cards draw again once it is in.
  function readOf(path) {
    let e = reads.get(path);
    if (!e || (e.error && Date.now() - e.at > READ_RETRY)) {
      e = { pending: true, at: Date.now() };
      reads.set(path, e);
      request('GET', path).catch(failed).then(r => {
        reads.set(path, r.ok && r.json && typeof r.json === 'object' ? { value: r.json, at: Date.now() } : { error: wtutil.errorText(r), at: Date.now() });
        schedule();
      });
    }
    return e.pending ? { pending: true } : e.error ? { error: e.error } : e.value;
  }
  // targetOf is what a write to GitHub of chat c writes to (GET /api/github/target): whether Workbench
  // writes to the repo from it, one it knows, or a workspace's chat's own (conv), and the pull request
  // numbered, as GitHub has it. forgetTarget forgets every chat's read of a pull request.
  const targetBase = (repo, number) => 'github/target?' + new URLSearchParams({ repo, ...(number ? { number } : {}) });
  const targetPath = (repo, number, c) => targetBase(repo, number) + (c && !fixed(c.scope) ? '&' + new URLSearchParams({ conv: c.id }) : '');
  const targetOf = (repo, number, c) => readOf(targetPath(repo, number, c));
  function forgetTarget(repo, number) {
    const base = targetBase(repo, number);
    for (const path of [...reads.keys()]) if (path === base || path.startsWith(base + '&conv=')) reads.delete(path);
  }
  // namesOf is what Jira calls the people, the teams and the custom fields a write to Jira names by
  // ID (GET /api/jira/names, its query agentutil.namesQuery's).
  const namesOf = q => readOf('jira/names?' + new URLSearchParams(q));
  // readSig changes as what a write's card of chat c shows of its reads does.
  function readSig(a, c) {
    const q = agentutil.namesQuery(a);
    return [a.repo ? targetPath(a.repo, a.number, c) : '', q ? 'jira/names?' + new URLSearchParams(q) : ''].map(path => {
      const e = path && reads.get(path);
      return !e ? '' : e.pending ? 'p' : e.error ? 'e' + e.error : JSON.stringify(e.value);
    }).join('/');
  }

  // taskName names a task of today's list by id, as a task space's check-off card shows it: its text
  // as the Today page has it, else the title of the task space at root (TASK.md's), '' for neither.
  function taskName(root, id) {
    let t = null;
    try { t = CB.today && typeof CB.today.task === 'function' ? CB.today.task(id) : null; } catch (err) { console.error(err); }
    return (t && typeof t.text === 'string' && t.text) || (CB.ws && typeof CB.ws.taskTitle === 'function' ? CB.ws.taskTitle(root) : '') || '';
  }

  // syncScope follows the tab to the scope it is in now: the composer's draft and the messages'
  // scroll stay with the chat they belong to, and the scope's chats load the first time.
  function syncScope() {
    const next = scopeNow();
    if (next === scope) return false;
    saveDraft();
    keepScroll();
    scope = next;
    restoreDraft();
    const p = here();
    if (p) begin(p);
    return true;
  }

  // ---- what the page keeps across reloads

  function keepView(key, patch) {
    if (!key) return;
    views = agentutil.keepView(views, key, patch);
    store.set('agent.views', views);
  }

  // keepDraft keeps the composer's draft for its chat once the typing paused; flushDraft at once.
  function keepDraft() {
    const key = viewKey();
    if (pendingDraft && pendingDraft.key !== key) flushDraft();
    if (!pendingDraft) pendingDraft = { key, text: '', timer: 0 };
    pendingDraft.text = inputEl.value;
    clearTimeout(pendingDraft.timer);
    pendingDraft.timer = setTimeout(flushDraft, KEEP_DELAY);
  }
  function flushDraft() {
    if (!pendingDraft) return;
    clearTimeout(pendingDraft.timer);
    const { key, text } = pendingDraft;
    pendingDraft = null;
    keepView(key, { draft: text });
  }

  // keepScroll keeps where the chat shown is scrolled to: nothing at the end, which follows what
  // comes.
  function keepScroll() {
    clearTimeout(scrollTimer);
    scrollTimer = 0;
    const c = current();
    if (c && msgsEl && shown() && msgsEl.childElementCount) keepView(c.id, { scroll: atEnd(msgsEl) ? null : Math.round(msgsEl.scrollTop) });
  }

  // ---- conversations

  // conv keeps a conversation as the server answered it ({id, title, created, updated, agent,
  // model, effort, readOnly, scope, root, kind, day, auto, messages, running, turn}; kind 'briefing' and its day
  // for a day's briefing, auto for one the page started on its own; a question's message has its
  // images, [{path, url, type}]) with what this page adds: the turn it streams (run), the question on
  // its way (asking, {text, images}), why the last question did not go (error, with the question to
  // send again, failed), the outcomes the server did not take yet (unsent), its unsent draft and the
  // images waiting in the composer for its next question (images), the change that question is about
  // (attach), and whether it loaded: a chat known from its list only is not, until GET
  // /api/agent/session.
  function conv(view, loaded = true) {
    let c = convs.get(view.id);
    if (!c) {
      convs.set(view.id, c = { run: null, following: '', ctrl: null, asking: null, error: '', failed: null, unsent: [],
        draft: (views[view.id] || {}).draft || '', images: [], stopping: false, attach: null });
    }
    Object.assign(c, { id: view.id, title: view.title || '', created: view.created, updated: view.updated, agent: agentutil.agentOf(view.agent),
      model: view.model || '', effort: view.effort || '', readOnly: !!view.readOnly, scope: view.scope || BOARD, root: view.root || '', kind: view.kind || '', day: view.day || '', auto: !!view.auto,
      messages: Array.isArray(view.messages) ? view.messages : [], running: !!view.running, turn: view.turn || '' });
    if (!c.running) c.stopping = false;
    c.loaded = c.loaded || loaded;
    return c;
  }

  // stub keeps a chat of a scope's list until it loads, so that it shows with its draft at once.
  function stub(p, id) {
    const s = id && !convs.has(id) && p.list.find(x => x.id === id);
    if (s) conv({ ...s, messages: [], running: false }, false);
  }

  const summary = c => ({ id: c.id, title: c.title, created: c.created, updated: c.updated, agent: c.agent, model: c.model, effort: c.effort,
    readOnly: c.readOnly, scope: c.scope, root: c.root, ...(c.kind ? { kind: c.kind, day: c.day } : {}), messages: c.messages.length, running: c.running });

  // setOpen shows a chat in its scope, '' the new chat, and remembers it.
  function setOpen(p, id) {
    p.openId = id || '';
    if (p.openId) openChats[p.id] = p.openId; else delete openChats[p.id];
    store.set('agent.open', openChats);
  }

  // loadList asks for a scope's chats; calls made while one runs share it.
  function loadList(p = here()) {
    if (!p) return Promise.resolve();
    if (!p.listing) {
      p.listing = (async () => {
        const r = await request('GET', 'agent/sessions?' + new URLSearchParams({ scope: p.id })).catch(failed);
        if (r.ok && Array.isArray(r.json)) { p.list = r.json; off = ''; }
        else if (r.status === 404) off = OFF;
        schedule();
      })().finally(() => { p.listing = null; });
    }
    return p.listing;
  }

  // loadConv asks for a conversation, and follows its turn when one runs; one that is gone is
  // forgotten.
  async function loadConv(id) {
    const r = await request('GET', 'agent/session?' + new URLSearchParams({ id })).catch(failed);
    if (r.ok && r.json && r.json.id === id) {
      const c = conv(r.json);
      if (c.running) follow(c);
      schedule();
      return c;
    }
    if (r.status === 404) drop(id);
    return null;
  }

  // drop forgets a conversation that is gone, deleted or pruned, and what the page kept of it; the
  // new chat shows in its place.
  function drop(id) {
    const c = convs.get(id);
    if (c && c.ctrl) c.ctrl.abort();
    convs.delete(id);
    for (const p of places.values()) {
      p.list = p.list.filter(s => s.id !== id);
      if (p.openId === id) {
        setOpen(p, '');
        if (p === here()) restoreDraft();
      }
    }
    for (const [k, v] of Object.entries(openChats)) if (v === id) delete openChats[k];
    store.set('agent.open', openChats);
    if (pendingDraft && pendingDraft.key === id) { clearTimeout(pendingDraft.timer); pendingDraft = null; }
    views = agentutil.forgetViews(views, [id]);
    store.set('agent.views', views);
    schedule();
  }

  // begin loads a scope's chats the first time its tab shows, and opens the one shown last there. It
  // answers that work, which every call shares (p.started), so a caller that opens a chat waits for
  // it rather than have it open the one shown last after.
  function begin(p) {
    if (!p.started) {
      p.started = (async () => {
        const want = openChats[p.id] || '';
        await loadList(p);
        if (want && p.list.some(s => s.id === want)) {
          stub(p, want);
          p.openId = want;
          if (p === here()) restoreDraft();
          await loadConv(want);
        } else if (want && !off) {
          delete openChats[p.id];
          store.set('agent.open', openChats);
        }
        p.ready = true;
        if (p === here()) render('saved');
      })();
    }
    return p.started;
  }

  // openConv shows a chat of the scope shown, '' its new chat, each with its own draft and scroll,
  // and gives the composer the keyboard unless focus is false.
  function openConv(id, { focus = true } = {}) {
    const p = here();
    if (!p) return;
    saveDraft();
    keepScroll();
    stub(p, id);
    setOpen(p, id);
    restoreDraft();
    render('saved');
    if (id) loadConv(id).then(() => { if (current() && current().id === id) render('saved'); });
    if (focus) focusInput();
  }

  // newChat shows the scope's new chat, with agent when one is given.
  function newChat(agent) {
    const p = here();
    if (!p) return;
    if (agent) pickBlankAgent(p, agent);
    openConv('');
  }

  // remove deletes a chat: a hold (CB.notify.hold), as its messages go for good, so it goes from
  // Workbench at 0 and its Undo keeps the chat; a second Delete of it meanwhile does nothing.
  const removing = new Set();
  async function remove(id) {
    if (removing.has(id)) return;
    const s = convs.get(id) || (here() && here().list.find(x => x.id === id));
    removing.add(id);
    try {
      const title = agentutil.titleOf(s);
      const o = await CB.notify.hold({ text: `Deleting the chat “${title}”`, failed: 'Not deleted', done: `Deleted the chat “${title}”`, also: s && s.running ? 'its answer stops' : '', undone: 'the chat stays',
        commit: { method: 'POST', url: '/api/agent/delete', body: { id } } });
      if (o.state === 'undone') return;
      const a = o.answer || {};
      if (o.state !== 'done' && a.status !== 404) return; // its hold says it did not go (CB.notify)
      drop(id);
      loadList();
    } finally {
      removing.delete(id);
    }
  }

  async function rename(c, title) {
    const r = await request('POST', 'agent/rename', { id: c.id, title }).catch(failed);
    if (r.ok && r.json) { conv(r.json); loadList(); } else CB.notify.fail({ text: 'Cannot rename the chat: ' + wtutil.errorText(r) });
    render();
  }

  // newSession opens the board's New Ticket Session dialog on its Jira ticket or No ticket side.
  function newSession(mode) {
    if (CB.dash && typeof CB.dash.newTicketSession === 'function') CB.dash.newTicketSession('', { mode });
    else toast('Ticket sessions are not available');
  }

  // ---- the agent, the model and the effort

  // pickBlankAgent sets the agent of a scope's new chat, which the new chats of the scopes not seen
  // yet take too (agent.agent); another agent starts on its default model.
  function pickBlankAgent(p, agent) {
    const b = p.blank, next = agentutil.agentOf(agent);
    if (next !== b.agent) b.model = '';
    b.agent = next;
    b.effort = agentutil.effortOf(b.agent, b.effort);
    keepView(agentutil.newKey(p.id), { agent: b.agent, model: b.model, effort: b.effort });
    store.set('agent.agent', b.agent);
  }

  // pickBlankRun sets the model and effort a scope's new chat runs on, those given ('' a default).
  function pickBlankRun(p, { model, effort }) {
    const b = p.blank;
    if (model != null) b.model = agentutil.modelOf(model);
    if (effort != null) b.effort = agentutil.effortOf(b.agent, effort);
    keepView(agentutil.newKey(p.id), { agent: b.agent, model: b.model, effort: b.effort });
  }

  // loadModels asks once which model each agent's default runs (GET /api/agent/models), which the
  // model picker names.
  function loadModels() {
    if (defaultsAsked) return;
    defaultsAsked = true;
    request('GET', 'agent/models').then(r => {
      if (!r.ok || !r.json) return;
      defaults = wtutil.modelDefaults(r.json);
      schedule();
    }).catch(() => { defaultsAsked = false; });
  }

  // pickModel sets the model of the next turns of what the composer belongs to, '' its default.
  async function pickModel(model) {
    const h = holder(), c = current();
    if (!h) return;
    if (!c) {
      h.model = model;
      keepView(agentutil.newKey(here().id), { agent: h.agent, model, effort: h.effort });
      render();
      return;
    }
    const was = c.model;
    c.model = model;
    render();
    const r = await request('POST', 'agent/settings', { id: c.id, model }).catch(failed);
    if (r.ok && r.json) conv(r.json);
    else { c.model = was; CB.notify.fail({ text: 'Cannot change the model: ' + wtutil.errorText(r) }); }
    render();
  }

  // pickEffort sets the effort of the next turns of what the composer belongs to.
  async function pickEffort(effort) {
    const h = holder(), c = current();
    if (!h) return;
    if (!c) {
      h.effort = effort;
      keepView(agentutil.newKey(here().id), { agent: h.agent, model: h.model, effort });
      render();
      return;
    }
    const was = c.effort;
    c.effort = effort;
    render();
    const r = await request('POST', 'agent/settings', { id: c.id, effort }).catch(failed);
    if (r.ok && r.json) conv(r.json);
    else { c.effort = was; CB.notify.fail({ text: 'Cannot change the effort: ' + wtutil.errorText(r) }); }
    render();
  }

  // fullAccessOf reports whether the next turns of what the composer belongs to may act: every chat
  // but a read-only one, a question's and a briefing's, which only read.
  const fullAccessOf = h => !!h && !h.readOnly && h.kind !== agentutil.QUESTION && h.kind !== 'briefing';

  // toggleAccess makes what the composer belongs to read-only, or gives it full access again; a new
  // chat keeps it for the scope's next new chats too.
  async function toggleAccess() {
    const h = holder(), c = current();
    if (!h) return;
    const readOnly = !h.readOnly;
    if (!c) {
      h.readOnly = readOnly;
      keepView(agentutil.newKey(here().id), { readOnly: readOnly || null });
      render();
      return;
    }
    c.readOnly = readOnly;
    render();
    const r = await request('POST', 'agent/settings', { id: c.id, readOnly }).catch(failed);
    if (r.ok && r.json) conv(r.json);
    else { c.readOnly = !readOnly; CB.notify.fail({ text: 'Cannot change the access: ' + wtutil.errorText(r) }); }
    render();
  }

  // ---- turns

  // editorContext is what the editor shows of the workspace at root, as a question takes it
  // (agentutil.editorContext): the file open, the lines selected and the Changes view's base; null
  // when the editor shows another workspace.
  function editorContext(root) {
    const ws = workspace();
    if (!ws || !root || ws.root !== root || !CB.groups || !CB.actions) return null;
    const ed = CB.groups.activeEditor(), info = ed ? CB.actions.selectionInfo(ed) : null;
    if (info && info.f && info.f.binary) return null; // a picture or another binary is no text to take as context
    return agentutil.editorContext(info, root, S.base);
  }

  // todayContext is the Today page as the user sees it, which each question of a today chat takes
  // along (CB.today.context(), today.js), cut at what the server takes; '' before the page has data,
  // or without it.
  function todayContext() {
    let s = '';
    try { s = CB.today && typeof CB.today.context === 'function' ? String(CB.today.context() || '') : ''; } catch (err) { console.error(err); }
    return agentutil.cutBytes(s, agentutil.TODAY_MAX);
  }

  // todayDay is the day Today shows (CB.today.day(), the server's), else the day by the clock, days
  // starting where the Today page last heard they do (dashutil.dayKey).
  function todayDay() {
    let d = null;
    try { d = CB.today && typeof CB.today.day === 'function' ? CB.today.day() : null; } catch (err) { console.error(err); }
    return typeof d === 'string' && DAY.test(d) ? d : dashutil.dayKey(Date.now(), store.get('today.dayStart', dashutil.DAY_START));
  }

  // withToday adds the Today page to the body of a question in a today chat, when it has something.
  function withToday(c, body) {
    const today = c.scope === TODAY ? todayContext() : '';
    return today ? { ...body, today } : body;
  }

  // send asks a question in the chat shown, with images ([{path, url, type}], uploaded from the
  // composer), making the scope's new chat first. The change it is about (attach) goes in place of
  // what the editor shows, and stays for Retry while the question does not go, as its images do; a
  // today chat's question takes the Today page along; with images, its text may be empty. It answers
  // whether the chat took the question: refused (no question, a problem with it, a chat still
  // answering), false, its images back in the composer; else true, the question then answered or
  // kept with Retry.
  async function send(text, images = []) {
    const q = String(text || '').trim();
    const p = here();
    const refuse = () => { putBack(images); return false; };
    if ((!q && !images.length) || off || !p) return refuse();
    const problem = agentutil.questionProblem(q);
    if (problem) { toast(problem, 6000); return refuse(); }
    let c = current();
    if (c && (c.running || c.asking)) { toast('Wait for the answer, or stop it'); return refuse(); }
    const asking = { text: q, images };
    if (!c) {
      const b = p.blank;
      if (b.asking) return refuse();
      Object.assign(b, { asking, error: '', failed: null });
      render('end');
      const r = await request('POST', 'agent/sessions', { scope: p.id, agent: b.agent, model: b.model, effort: b.effort,
        ...(b.readOnly ? { readOnly: true } : {}), ...(b.kind ? { kind: b.kind } : {}) }).catch(failed);
      b.asking = null;
      if (!r.ok || !r.json || !r.json.id) {
        Object.assign(b, { error: 'Cannot start a chat: ' + wtutil.errorText(r), failed: asking });
        render('end');
        return true;
      }
      c = conv(r.json);
      c.attach = b.attach;
      b.attach = null;
      b.kind = '';
      p.list = [summary(c), ...p.list.filter(s => s.id !== c.id)];
      if (!p.openId) {
        setOpen(p, c.id);
        b.draft = '';
        keepView(agentutil.newKey(p.id), { draft: '' });
      }
    }
    const attach = c.attach;
    Object.assign(c, { asking, error: '', failed: null, attach: null });
    render('end');
    const sent = untold(c);
    const body = withToday(c, { id: c.id, text: q, model: c.model, effort: c.effort, ...(sent.length ? { applied: sent } : {}) });
    const ctx = fixed(c.scope) ? null : attach ? { ...attach, ...(S.base ? { base: S.base } : {}) } : editorContext(c.root);
    if (ctx) body.context = ctx;
    if (images.length) { body.images = images.map(im => im.path); const names = typeof attachutil === 'undefined' ? null : attachutil.imageNames(images); if (names) body.imageNames = names; }
    const r = await request('POST', 'agent/ask', body).catch(failed);
    c.asking = null;
    took(c, r, asking, sent);
    if (r.status !== 202) c.attach = c.attach || attach;
    render('end');
    return true;
  }

  // untold is what a question tells the agent of its proposals besides what the server keeps: the
  // outcomes it did not take yet (unsent) and why the page refused the proposals it was not told of
  // yet (agentutil.refusedOutcome), the latest APPLIED_MAX.
  function untold(c) {
    const known = agentutil.outcomes(c.messages, c.unsent);
    const refusals = c.messages.filter(m => m.role === 'assistant').flatMap(m => segments(c, m).filter(s => s.kind === 'refused')
      .map(s => agentutil.refusedOutcome(m.id, s))).filter(o => !known.has(o.ref));
    return [...c.unsent, ...refusals].slice(-APPLIED_MAX);
  }

  // putBack returns the images of a question that did not go to the composer, for the question its
  // chat asks next.
  function putBack(images) {
    const h = holder();
    if (!images.length || !h || !tray) return;
    tray.set(h.images);
    tray.put(images);
  }

  // askHere asks a question from elsewhere on the page (CB.agent.ask), the Agent tab showing: in the
  // chat it shows, or in its scope's new chat while that one answers (the day's briefing being
  // written, say), or, for a question whose answer is to be a card (cards: a hand-off of the palette's),
  // while it is a question's, which proposes nothing; the new chat then is no question's. It answers
  // whether the tab took the question.
  async function askHere(text, { cards = false } = {}) {
    if (CB.rp) CB.rp.show('agent');
    syncScope();
    const p = here();
    if (p) await begin(p);
    const c = current();
    if (c && (c.running || c.asking || (cards && c.kind === agentutil.QUESTION))) openConv('', { focus: false });
    if (cards && p && !current()) p.blank.kind = '';
    return send(text);
  }

  // retry asks again what did not get its answer: a question that did not go, or the last one, whose
  // answer failed, stopped or got lost.
  async function retry(c) {
    const h = c || (here() && here().blank);
    if (!h) return undefined;
    if (h.failed) {
      const { text, images } = h.failed;
      Object.assign(h, { failed: null, error: '' });
      return send(text, images);
    }
    if (!c) return undefined;
    c.error = '';
    render('end');
    const sent = untold(c);
    const r = await request('POST', 'agent/ask', withToday(c, { id: c.id, retry: true, model: c.model, effort: c.effort, ...(sent.length ? { applied: sent } : {}) })).catch(failed);
    took(c, r, null, sent);
    render('end');
    return undefined;
  }

  // took acts on what POST /api/agent/ask answered: a turn started, one that runs already, or a
  // question that did not go (asked, {text, images}; null for a retry, which the server asks again
  // as it kept it), which the conversation shows with Retry.
  function took(c, r, asked, sent) {
    if (r.status === 202 && r.json) {
      c.unsent = c.unsent.filter(o => !sent.includes(o));
      conv(r.json);
      follow(c);
      loadList(place(scopeOf(c)));
      return;
    }
    if (r.status === 409 && r.json && r.json.turn) {
      Object.assign(c, { running: true, turn: r.json.turn });
      follow(c);
      return;
    }
    Object.assign(c, { error: r.status === 429 ? wtutil.errorText(r) : 'Cannot send: ' + wtutil.errorText(r), failed: asked });
  }

  // scopeOf is the scope whose chats list a conversation: the place that lists it, else the scope it
  // was made in.
  function scopeOf(c) {
    for (const p of places.values()) if (p.list.some(s => s.id === c.id)) return p.id;
    return c.scope;
  }

  async function stop(c) {
    if (!c || !c.running || c.stopping) return;
    c.stopping = true;
    render();
    const r = await request('POST', 'agent/stop', { id: c.id }).catch(failed);
    if (!r.ok && r.status !== 404) {
      c.stopping = false;
      CB.notify.fail({ text: 'Cannot stop: ' + wtutil.errorText(r) });
      render();
    }
  }

  // follow reads a turn's events into its run until done, then loads the conversation for the answer
  // as it was kept, and tells the other scripts the turn ended (cb:agent-turn {id, scope, kind, day,
  // ok}). The server replays a turn's events to every reader, so after a dropped connection or a
  // reload it reads from the start again and skips what it handled; a turn the server no longer knows
  // ends lost.
  async function follow(c) {
    const turn = c.turn;
    if (!turn || c.following === turn) return;
    c.following = turn;
    const run = c.run = wtutil.newRun();
    const job = { seen: 0 };
    let attempts = 0, ctrl = null;
    while (!run.done && c.turn === turn && convs.get(c.id) === c) {
      ctrl = c.ctrl = new AbortController();
      let res = null;
      try { res = await fetch('/api/agent/stream?' + new URLSearchParams({ id: c.id, turn }), { signal: ctrl.signal, cache: 'no-store', headers: { Accept: 'text/event-stream' } }); } catch { /* down, restarting or dropped */ }
      if (res && res.status === 401) { location.href = '/login.html' + location.hash; return; }
      if (res && res.status === 404) { wtutil.fold(run, { type: 'done', ok: false, lost: true, error: LOST }); break; }
      if (res && res.ok && res.body) {
        const feed = wtutil.sseParser(), fresh = wtutil.replayFilter(job);
        const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
        try {
          while (!run.done) {
            const { value, done } = await reader.read();
            if (done) break;
            for (const msg of feed(value)) {
              if (!fresh()) continue;
              attempts = 0;
              wtutil.fold(run, wtutil.parseEvent(msg));
              schedule();
            }
          }
        } catch { /* dropped or aborted */ }
        if (run.done) ctrl.abort(); // the server may keep the stream open
      }
      if (run.done || convs.get(c.id) !== c) break;
      if (attempts >= GIVE_UP) { wtutil.fold(run, { type: 'done', ok: false, lost: true, error: LOST }); break; }
      await sleep(dashutil.backoff(attempts++));
    }
    if (c.ctrl === ctrl) c.ctrl = null;
    if (c.following === turn) c.following = '';
    if (convs.get(c.id) !== c) return;
    await loadConv(c.id);
    if (run.done) CB.emit('agent-turn', { id: c.id, scope: c.scope, kind: c.kind, day: c.day, ok: run.done.ok });
    if (c !== current() && run.done && !run.done.lost && !c.auto) toast(`${labelOf(c)} answered in “${agentutil.titleOf(c)}”`, 5000);
    loadList(place(scopeOf(c)));
    render();
  }

  // ---- proposals

  // segments are the parts of a kept answer, which never changes but with the workspace's ticket and
  // whether the workspace is known for a task space.
  function segments(c, m) {
    const k = c.id + ':' + m.id, ctx = actx(c);
    let s = segCache.get(k);
    if (!s || s.text !== m.text || s.key !== ctx.key || s.taskSpace !== ctx.taskSpace) {
      segCache.set(k, s = { text: m.text, key: ctx.key, taskSpace: ctx.taskSpace, segs: agentutil.parseAnswer(m.text, ctx) });
    }
    return s.segs;
  }

  // board runs one of the board's flows for a proposal, {ok, text} telling how it went.
  function board(name, ...args) {
    const d = CB.dash;
    if (!d || typeof d[name] !== 'function') return { ok: false, text: 'The board is not available here' };
    return d[name](...args);
  }
  // opened is how an action went that opens something for the user to go on with.
  const opened = (r, text) => (r && r.ok === false ? r : { ok: true, text });
  const onBoard = key => { const d = boardData(); return !!d && Array.isArray(d.tickets) && d.tickets.some(t => t && t.key === key); };

  // details shows a ticket's details: the Ticket tab beside a workspace whose ticket it is
  // (CB.rp.ticket), else the board's drawer.
  function details(key) {
    if (CB.rp && CB.rp.place() !== BOARD && typeof CB.rp.ticket === 'function' && CB.rp.ticket() === key) {
      CB.rp.show('ticket');
      return { ok: true };
    }
    return board('details', key);
  }

  // planOf are an action's plan options as the board's flows take them: planner_effort as plannerEffort.
  const planOf = a => ({ plan: a.plan, planner: a.planner, plannerEffort: a.planner_effort });

  // APPLY runs each action a card applies but the writes to Jira and GitHub (write), its outcome {ok,
  // text}: the board's flows, today's list, GitHub in a new tab, or the editor. Beside Today, Jira
  // stays as it is but for those writes: a ticket session started there leaves its issue where it is
  // (transition false), and a ticket moved to the merged lane there leaves its issue to the next
  // refresh, which takes it to the merged status, one moved to the review lane its issue as it is
  // (leaveJira, remember false).
  const APPLY = {
    start_ticket: (a, c) => board('startSession', a.key, { model: a.model, effort: a.effort, review: a.review, ...planOf(a), extra: a.extra, lane: a.lane,
      ...(c.scope === TODAY ? { transition: false } : {}) }),
    start_no_ticket: a => board('createItem', { title: a.title, acs: a.acs, guidance: a.guidance, model: a.model, effort: a.effort, review: a.review,
      ...planOf(a), start: a.start !== false }),
    set_status: (a, c) => board('move', a.key, a.status, c.scope === TODAY ? { leaveJira: true, remember: false } : {}),
    refresh: () => board('refreshNow'),
    archive: a => board('archive', a.key),
    clean_up: a => (onBoard(a.key) ? opened(board('clean', a.key), `Opened Clean up for ${a.key}`) : { ok: false, text: `${a.key} is not on the board` }),
    open_ticket: a => opened(details(a.key), `Showed ${a.key}'s details`),
    attach: a => board('attach', a.key),
    prefill_new_session: a => opened(board('newTicketSession', a.mode === 'local' ? '' : a.key || '', { ...a, ...planOf(a) }),
      `Opened New ticket workspace${a.mode === 'local' ? ' on its No ticket side' : a.key ? ' for ' + a.key : ''}, filled in`),
    open_file: (a, c) => openPath(c, a.path, { line: a.line }),
    open_review: (a, c) => openPath(c, a.path, { review: true }),
    add_task: a => addTask(a),
    task_done: a => taskDone(a),
    open_pr: a => openPR(a.url),
    nudge_session: a => sendToSession(a),
    show_on_board: a => showOnBoard(a),
  };

  // write applies a write to Jira or GitHub, the card ref of conversation c: its route, which names
  // the card (agentutil.writeRequest), applies it once whichever tab asks, and records how it went as
  // the card's outcome itself, which the conversation, read again, shows. A request that got no answer
  // may have reached Workbench all the same: the card says so (NO_ANSWER) until the conversation shows
  // what became of it; one the route refused before it took the card leaves the card as it was. What
  // the write changed is read again: cb:jira-changed names the issues, whose details the board fetches
  // again as it polls, which lists an issue created once the to-do lane was read again;
  // cb:github-changed the pull request, whose card, PRs tab and inbox read it again, as its card here
  // does.
  async function write(c, ref, a) {
    const k = c.id + ':' + ref;
    const { path, body } = agentutil.writeRequest(a, c.id, ref);
    const r = await request('POST', path, body).catch(failed);
    if (!r.status) { lost.set(k, agentutil.NO_ANSWER); return; }
    await loadConv(c.id);
    const o = agentutil.outcomes(c.messages, c.unsent).get(ref);
    if (!o) {
      if (r.ok || r.status === 409) lost.set(k, agentutil.NO_ANSWER);
      else CB.notify.fail({ text: `Not applied: ${wtutil.errorText(r)}` });
      return;
    }
    lost.delete(k);
    if (!r.ok || !o.ok) return;
    if (agentutil.writeTarget(a) === 'Jira') CB.emit('jira-changed', { keys: [...agentutil.actionKeys(a), agentutil.createdKey(o.text)].filter(Boolean), created: a.action === 'jira_create' });
    else {
      if (a.number) forgetTarget(a.repo, a.number);
      CB.emit('github-changed', { url: agentutil.prOfAction(a), repo: a.repo });
    }
  }

  // watchApplying reads a conversation again while a write of one of its cards runs that this page
  // does not wait on (another tab's, or one asked before a reload), until its outcome is in.
  function watchApplying(c) {
    if (polls.has(c.id)) return;
    const elsewhere = [...agentutil.outcomes(c.messages, c.unsent)].some(([ref, o]) => o.applying && !busy.has(c.id + ':' + ref));
    if (!elsewhere) return;
    polls.set(c.id, setTimeout(() => { loadConv(c.id).finally(() => { polls.delete(c.id); schedule(); }); }, APPLY_POLL));
  }

  // sendToSession sends a proposal's message to its ticket's Claude session (POST /api/tickets/message),
  // with Enter, as Send Now sends a round, in the terminal's size; the board shows its session's new
  // state as it polls.
  async function sendToSession(a) {
    const size = CB.term && typeof CB.term.size === 'function' ? CB.term.size() : {};
    const r = await request('POST', 'tickets/message', { key: a.key, text: a.text, ...size }).catch(failed);
    if (r.ok && CB.dash) CB.dash.refresh();
    return agentutil.sentOutcome(a.key, r);
  }

  // addTask adds a proposal's item to today's list (POST /api/today/tasks), on the day Today shows,
  // and tells the Today page (cb:today-changed); the list names an item it had already.
  async function addTask(a) {
    const day = todayDay(), ref = {};
    if (a.ticket) ref.ticket = a.ticket;
    if (a.pr) ref.pr = a.pr;
    const r = await request('POST', 'today/tasks', { day, op: 'add', text: a.text, ref, source: 'agent' }).catch(failed);
    if (r.status === 404) return { ok: false, text: "Today's list is not available here" };
    if (!r.ok) return { ok: false, text: `Cannot add it to today's list: ${wtutil.errorText(r)}` };
    CB.emit('today-changed', { day });
    return { ok: true, text: r.json && r.json.duplicate ? "Already on today's list" : "Added to today's list" };
  }

  // taskDone checks a task space's task off today's list (POST /api/today/tasks, op update), on the
  // day Today shows, where a task carried over keeps its id, and tells the Today page.
  async function taskDone(a) {
    const day = todayDay();
    const r = await request('POST', 'today/tasks', { day, op: 'update', id: a.id, done: true }).catch(failed);
    if (r.status === 404 && !r.json) return { ok: false, text: "Today's list is not available here" };
    if (!r.ok) return { ok: false, text: `Cannot check it off: ${wtutil.errorText(r)}` };
    CB.emit('today-changed', { day });
    return { ok: true, text: "Checked it off today's list" };
  }

  // openPR opens a pull request on GitHub in a new tab, which the page keeps no handle on.
  function openPR(url) {
    window.open(url, '_blank', 'noopener');
    return { ok: true, text: `Opened ${agentutil.prName(url)} on GitHub` };
  }

  // showOnBoard shows the Board filtered to the sessions in a state, or at a card, clearing a filter
  // that would hide it.
  function showOnBoard(a) {
    const d = CB.dash;
    if (!d || typeof d.setView !== 'function') return { ok: false, text: 'The board is not available here' };
    const data = boardData(), onIt = list => Array.isArray(list) && list.some(x => x && x.key === a.key);
    if (a.key && data && !onIt(data.tickets) && !onIt(data.todo && data.todo.issues)) return { ok: false, text: `${a.key} is not on the board` };
    d.setView(BOARD, a.key ? { key: a.key } : { filter: [a.filter] });
    return { ok: true, text: a.key ? `Showed ${a.key} on the board` : `Showed the cards with a session ${dashutil.filterLabel([a.filter])}` };
  }

  // openPath opens a file of a workspace's conversation in the active editor group, at line, or its
  // review tab (the Changes view's diff of it), once its workspace shows.
  async function openPath(c, path, { line = 0, review = false } = {}) {
    const ws = workspace();
    if (!ws || ws.root !== c.root) return { ok: false, text: 'Open its workspace first' };
    if (typeof revealEditor === 'function') revealEditor(); // app.js: out from under a maximized panel
    const abs = c.root + '/' + path;
    try {
      if (review) await CB.groups.open(abs, { kind: 'review', preview: true, push: true });
      else await openFile(abs, line ? { line: line - 1, center: true } : {});
    } catch (err) {
      return { ok: false, text: (err && err.message) || `Cannot open ${path}` };
    }
    return { ok: true, text: review ? `Opened the review of ${path}` : `Opened ${path}${line ? ':' + line : ''}` };
  }

  // stateOf is what a card of conversation c shows (agentutil.cardState): what became of it, then
  // 'unknown' for a write that got no answer, then 'refused' for a write whose card offers no Apply
  // (agentutil.cardRefusal).
  function stateOf(c, ref, action) {
    const k = c.id + ':' + ref, o = agentutil.outcomes(c.messages, c.unsent).get(ref);
    const state = agentutil.cardState(o, busy.has(k));
    if (state !== 'ready') return state;
    if (lost.has(k)) return 'unknown';
    return agentutil.cardRefusal(action, actx(c)) ? 'refused' : 'ready';
  }

  // apply applies a proposal: only once its card offers it (agentutil.canApply), so that a write goes
  // once from this page, as its route takes it once from any. A write's route records how it went
  // itself (write); another proposal's outcome goes to the conversation from here.
  async function apply(c, ref, action) {
    const k = c.id + ':' + ref;
    if (busy.has(k) || !(APPLY[action.action] || agentutil.isWrite(action)) || !agentutil.canApply(stateOf(c, ref, action), action)) return;
    busy.add(k);
    render();
    if (agentutil.isWrite(action)) await write(c, ref, action);
    else {
      let out;
      try { out = await APPLY[action.action](action, c); } catch (err) { out = { ok: false, text: err.message }; }
      await record(c, { ref, action, ok: !!(out && out.ok), result: String((out && out.text) || '') });
    }
    busy.delete(k);
    render();
  }

  // dismiss tells the conversation a proposal was dismissed, with why a write's card offered no Apply
  // (agentutil.cardRefusal), or why the page refused a proposal (seg, a 'refused' segment).
  function dismiss(c, ref, action, seg) {
    const outcome = seg ? { ...agentutil.refusedOutcome(ref.split('.')[0], seg), dismissed: true }
      : { ref, action, ok: false, dismissed: true, result: agentutil.cardRefusal(action, actx(c)) };
    return record(c, outcome).then(() => render());
  }

  // record tells the conversation what became of a proposal, its action as the server takes it
  // (agentutil.compactAction: a write's long Markdown cut); an outcome the server does not take now
  // waits here and goes with the next question.
  async function record(c, outcome) {
    const told = { ...outcome, action: outcome.refused ? outcome.action : agentutil.compactAction(outcome.action) };
    const r = await request('POST', 'agent/applied', { id: c.id, ...told }).catch(failed);
    if (r.ok && r.json) conv(r.json);
    else if (r.status === 409) await loadConv(c.id);
    else c.unsent.push(told);
  }

  function cardAct(c, ref, what) {
    const [id, index] = String(ref).split('.');
    const m = c.messages.find(x => x.id === id);
    const seg = m && segments(c, m).find(s => (s.kind === 'action' || s.kind === 'refused') && s.index === +index);
    if (!seg) return;
    if (seg.kind === 'refused') { if (what === 'dismiss') dismiss(c, ref, null, seg); return; }
    if (what === 'apply') apply(c, ref, seg.action); else dismiss(c, ref, seg.action);
  }

  // ---- drawing

  function schedule() {
    if (!frame) frame = requestAnimationFrame(() => { frame = 0; render(); });
  }

  // render draws the tab, in the scope it is in now. jump 'end' scrolls the messages to the end,
  // 'saved' to where the chat shown was left; else they follow what is added while at the end.
  function render(jump) {
    if (!paneEl || !shown()) return;
    if (syncScope() && !jump) jump = 'saved';
    renderBar();
    renderBody(jump);
  }

  function renderBar() {
    if (renaming) return;
    const c = current(), h = holder();
    // no chat to switch or start (a workspace that is no project yet): the chats' menu and New chat
    // stay in the head, disabled, saying why (w127c)
    if (!h) {
      setHTML(barEl, '<span class="ag-chat-st" role="status"><b>Chat</b></span>' +
        `<button class="ag-conv" data-ag="chats" data-menu disabled title="${esc(NO_PROJECT)}"><span class="ag-conv-dot"></span><span class="ag-conv-title">New chat</span><span class="chev-d"></span></button>` +
        `<button class="icon-btn ag-new" data-ag="new" data-menu disabled title="${esc(NO_PROJECT)}" aria-label="New chat">${ICON.plus}</button>`);
      return;
    }
    const title = c ? agentutil.titleOf(c) : 'New chat';
    const tip = `${title}\n${labelOf(h)}, ${modelText(h)}${h.effort ? ', effort ' + h.effort : ''}\nYour chats: switch, rename, delete`;
    const chip = [h.model && agentutil.modelName(h.agent, h.model), h.effort].filter(Boolean).join(' · ');
    // D-02: the head names the chat and what it is doing, apart from the session's own line above
    const doing = agentutil.chatState(c);
    setHTML(barEl, `<span class="ag-chat-st" role="status" title="This chat, not the workspace's agent session"><b>Chat</b>${doing ? ` · <span class="ag-chat-doing">${esc(doing)}</span>` : ''}</span>` +
      `<button class="ag-conv${c && c.running ? ' running' : ''}" data-ag="chats" data-menu title="${esc(tip)}">` +
      `<span class="ag-conv-dot"></span>${mark(h.agent)}<span class="ag-conv-title">${esc(title)}</span>` +
      (chip ? `<span class="ag-conv-effort">${esc(chip)}</span>` : '') + '<span class="chev-d"></span></button>' +
      `<button class="icon-btn ag-new" data-ag="new" data-menu title="New chat" aria-label="New chat">${ICON.plus}</button>`);
  }

  function renderBody(jump) {
    const c = current(), h = holder(), p = here(), ws = workspace();
    const edit = ws && h ? editorContext(ws.root) : null;
    const empty = !off && !!h && !h.asking && !h.error && (!c || (!c.messages.length && !c.running));
    const reading = !off && !!h && ((!!c && !c.loaded) || (empty && !p.ready));
    msgsEl.classList.toggle('ag-centered', !reading && (empty || !!off || !h));
    const follows = jump === 'end' || atEnd(msgsEl);
    if (off) patch(msgsEl, [{ id: '~off', sig: off, build: () => noteEl(off) }]);
    else if (!h) patch(msgsEl, [{ id: '~noproject', sig: NO_PROJECT, build: () => noteEl(NO_PROJECT) }]);
    else if (c && !c.loaded) patch(msgsEl, [{ id: '~loading', sig: 'loading', build: () => div('ag-sk', paneutil.skeleton(4, { late: true })) }]);
    else if (empty && !p.ready) patch(msgsEl, [{ id: '~loading-list', sig: 'loading', build: () => div('ag-sk', paneutil.skeleton(4, { late: true })) }]);
    else if (empty) {
      const e = emptyView(ws, edit);
      patch(msgsEl, [{ id: '~empty', sig: e.sig, build: e.build }]);
    } else patch(msgsEl, items(c));
    fitFolds(msgsEl);
    fitEmpty();
    if (jump === 'saved' && c && c.messages.length) {
      const top = (views[c.id] || {}).scroll;
      msgsEl.scrollTop = top == null ? msgsEl.scrollHeight : top;
    } else if (follows) msgsEl.scrollTop = msgsEl.scrollHeight;
    renderComposer(c, ws, edit);
  }

  // items are the conversation's elements: its questions, its answers with their proposals and
  // what became of them, the question on its way, the answer streaming in, and why a question got
  // no answer, with Retry.
  function items(c) {
    const out = [], keys = linkedKeys(c), h = c || here().blank, own = '~' + (c ? c.id : 'new') + ':';
    if (c) {
      const openTodo = c.scope === TODAY ? new Set() : openIssues();
      const ctx = { ...actx(c), c, keys, openTodo };
      const outcomes = agentutil.outcomes(c.messages, c.unsent);
      const ended = agentutil.lastTurn(c);
      const lastAnswer = c.messages.findLastIndex(m => m.role === 'assistant');
      const cards = new Set(c.messages.filter(m => m.role === 'assistant').flatMap(m => segments(c, m).filter(s => s.kind === 'action' || s.kind === 'refused')
        .map(s => agentutil.refOf(m.id, s.index))));
      c.messages.forEach((m, i) => {
        if (m.role === 'user') out.push({ id: m.id, sig: 'u', build: () => userEl(m.text, m.at, m.context, m.images) });
        else if (m.role === 'applied' && !cards.has(m.ref)) out.push({ id: m.id, sig: 'n', build: () => noteEl(outcomeLine(m, ctx)) });
        if (m.role !== 'assistant') return;
        const segs = segments(c, m);
        const retry = i === lastAnswer && (ended === 'failed' || ended === 'stopped');
        const states = segs.filter(s => s.kind === 'action' || s.kind === 'refused').map(s => {
          const ref = agentutil.refOf(m.id, s.index), o = outcomes.get(ref);
          return (s.kind === 'action' ? stateOf(c, ref, s.action) : agentutil.cardState(o, false)) + (o ? o.text : lost.get(c.id + ':' + ref) || '');
        });
        const tasks = ctx.taskName ? segs.filter(s => s.kind === 'action' && s.action.action === 'task_done').map(s => ctx.taskName(s.action.id)) : [];
        const writes = segs.filter(s => s.kind === 'action' && agentutil.isWrite(s.action)).map(s => readSig(s.action, c));
        out.push({ id: m.id, sig: [m.text.length, m.error || '', retry, keys.size, ctx.key || '', [...openTodo].join(), agentutil.costLine(m), attachPrefix(), ctx.jiraTeam,
          ...states, ...tasks, ...writes].join('\u0001'),
          build: () => answerEl(m, segs, outcomes, retry, ctx) });
      });
      watchApplying(c);
      if (ended === 'lost' && !c.asking) out.push({ id: own + 'lost', sig: 'lost', build: () => errorEl(LOST, true) });
    }
    if (h.asking) out.push({ id: own + 'asking', sig: h.asking.text + '\u0001' + h.asking.images.length, build: () => userEl(h.asking.text, '', null, h.asking.images) });
    if (c && c.running) {
      const run = c.run || wtutil.newRun();
      const ctx = { ...actx(c), c, keys, live: true };
      out.push({ id: own + 'live', sig: [run.text.length, run.log.length + run.dropped, !!c.stopping, keys.size].join(':'), build: () => liveEl(c, run, ctx) });
    }
    if (h.error) out.push({ id: own + 'error', sig: h.error, build: () => errorEl(h.error, true) });
    if (c && c.queued) {
      const next = agentutil.queueNext(c);
      out.push({ id: own + 'queued', sig: ['q', c.queued.text, c.queued.images.length, next].join('\u0001'), build: () => queuedEl(c.queued, next) });
      if (next === 'send' && !c.flushing) { c.flushing = true; queueMicrotask(() => { c.flushing = false; flushQueue(c); }); }
    }
    return out;
  }

  // patch makes a container's children the items ({id, sig, build}) in order, building again only
  // those whose signature changed.
  function patch(box, list) {
    const old = new Map([...box.children].map(el => [el.dataset.id, el]));
    let prev = null;
    for (const it of list) {
      let el = old.get(it.id);
      old.delete(it.id);
      if (!el || el._sig !== it.sig) {
        const fresh = it.build();
        fresh.dataset.id = it.id;
        fresh._sig = it.sig;
        if (el) el.replaceWith(fresh);
        el = fresh;
      }
      const at = prev ? prev.nextElementSibling : box.firstElementChild;
      if (el !== at) box.insertBefore(el, at);
      prev = el;
    }
    for (const el of old.values()) el.remove();
  }

  // userEl is a question, with its images, each opening in a new tab, and what the editor showed as
  // it was asked; a question of images alone shows them without a bubble.
  function userEl(text, at, context, images) {
    const el = div('ag-msg ag-user');
    el.textContent = text;
    if (at) el.title = when(at);
    const label = agentutil.contextLabel(context);
    const thumbs = CB.attach ? CB.attach.thumbsHTML(images) : '';
    if (!label && !thumbs) return el;
    const wrap = div('ag-asked');
    if (text || !thumbs) wrap.append(el);
    if (thumbs) wrap.insertAdjacentHTML('beforeend', thumbs);
    if (label) wrap.append(div('ag-asked-ctx', `${ICON.file}<span>${esc(label)}</span>`));
    return wrap;
  }

  // answerEl is a kept answer: its tool calls, its Markdown and proposals, why it ended short, and
  // what it cost and how long it took; a question's answer that came whole also offers Walkthrough,
  // beside its cost.
  function answerEl(m, segs, outcomes, retry, ctx) {
    const el = div('ag-msg ag-a');
    el.title = when(m.at);
    if (m.tools && m.tools.length) el.append(toolsEl(m.tools));
    if (segs.length) el.append(answerBody(segs, { ...ctx, m, outcomes }));
    if (m.error) el.append(errorEl(m.error, retry));
    const cost = agentutil.costLine(m), foot = div('ag-foot');
    if (cost) {
      const line = div('ag-cost', esc(cost));
      line.title = (m.costUSD > 0 ? 'What this answer cost at list price, and how long it took' : 'How long this answer took') + (m.turns > 0 ? `\n${m.turns === 1 ? '1 turn' : m.turns + ' turns'}` : '');
      foot.append(line);
    }
    if (agentutil.walkable(ctx.c, m)) {
      foot.insertAdjacentHTML('beforeend', `<button class="tbtn ag-walk" data-ag="walk" data-m="${esc(m.id)}" title="Tour the code this answer is about, step by step, in the Walkthrough tab">` +
        `${ICON.walk}<span>Walkthrough</span></button>`);
    }
    if (foot.childElementCount) el.append(foot);
    return el;
  }

  // walkAnswer has the Walkthrough tab write a walkthrough of the code an answer of a question's chat
  // is about (CB.walk.answer), named by the question it answers, and show it.
  function walkAnswer(c, id) {
    if (!c || !CB.walk || typeof CB.walk.answer !== 'function') { toast('Walkthroughs are not available here'); return; }
    CB.walk.answer({ conversation: c.id, answer: id, topic: agentutil.answerTopic(c, id) });
  }

  // openIssues are the keys of the issues of the to-do lane a ticket session an agent starts moves to
  // the start status in Jira, as CB.dash.startSession does in every scope but Today's: still to do
  // (category new) and not on the board.
  function openIssues() {
    const d = boardData(), list = v => (Array.isArray(v) ? v : []), on = new Set(list(d && d.tickets).map(t => t && t.key));
    return new Set(list(d && d.todo && d.todo.issues).filter(i => i && i.key && i.category === 'new' && !on.has(i.key)).map(i => i.key));
  }

  // liveEl is the answer streaming in: what the agent does now, and the text so far, whose proposals
  // can be applied once it is kept.
  function liveEl(c, run, ctx) {
    const el = div('ag-msg ag-a ag-live');
    const last = run.log[run.log.length - 1];
    const doing = c.stopping ? 'Stopping…' : !last ? 'Thinking…' : last.kind === 'tool' ? toolText(last) : last.text;
    // D-03: once the answer is being written the tool line folds to its sum and the spinner follows the text
    const writing = !!run.text.trim() && !c.stopping, sum = writing ? wtutil.toolSummary(run.log.filter(l => l.kind === 'tool')) : '';
    if (!writing) el.append(div('ag-activity', `<span class="ld-spin"></span><span class="ag-doing">${esc(doing)}</span>`));
    else if (sum) el.append(div('ag-activity ag-done', `<span class="ag-doing">${esc(sum)}</span>`));
    if (run.text.trim()) el.append(answerBody(agentutil.parseAnswer(run.text, { streaming: true, ...actx(c) }), ctx));
    if (writing) el.append(div('ag-activity ag-writing', '<span class="ld-spin"></span><span class="ag-doing">Writing…</span>'));
    return el;
  }

  function answerBody(segs, ctx) {
    const box = div('ag-answer');
    for (const s of segs) {
      if (s.kind === 'md') {
        const md = div('ag-md wt-a');
        md.append(markdown(s.text, ctx));
        box.append(md);
      } else if (s.kind === 'action') box.append(cardEl(s, ctx));
      else if (s.kind === 'refused') box.append(refusedEl(s, ctx));
      else box.append(div('ag-card', `<div class="ag-card-head"><span class="ld-spin"></span><span class="ag-card-title ag-dim">Writing a proposal…</span></div>`));
    }
    return box;
  }

  // markdown renders an answer's Markdown with the preview's renderer and sanitizer, as the
  // walkthrough's answers are: web links open in a new tab, the images of the attachments folder
  // show, other links and images stay text, raw HTML gets none of the app's classes, and code is
  // highlighted after. The board's ticket keys open their details; in a workspace, the code an
  // answer links, [name](path:42) (wtutil.codeTarget), and its file:line references open the file
  // there, and its own ticket's key its Ticket tab (ctx.keys).
  function markdown(md, ctx) {
    const frag = dropForeignClasses(sanitizeMarkdownHTML(renderMarkdownDoc(md)));
    if (typeof highlightFence === 'function') for (const pre of frag.querySelectorAll('pre[data-lang]')) pre.innerHTML = highlightFence(pre.textContent, pre.dataset.lang);
    if (typeof colorFences === 'function') colorFences(frag);
    for (const a of frag.querySelectorAll('a[href]')) {
      const href = a.getAttribute('href');
      if (/^(https?:|mailto:)/i.test(href) || mdIsAttachment(href)) { a.target = '_blank'; a.rel = 'noopener noreferrer'; continue; }
      const target = ctx.root ? wtutil.codeTarget(href) || agentutil.fileTarget(href) : '';
      a.removeAttribute('href');
      a.title = target ? 'Open ' + target : href;
      if (!target) continue;
      a.className = 'ag-ref goto'; // a code link, styled as the walkthrough's answers style theirs (walkthrough.css)
      a.dataset.ref = target;
      a.setAttribute('role', 'link');
      if (ctx.c) unlinkMissing(a, ctx.c, target);
    }
    for (const img of frag.querySelectorAll('img')) {
      const src = img.getAttribute('src') || '', own = ctx.root && ctx.c ? agentutil.imageTarget(src) : '';
      if (mdIsAttachment(src)) continue;
      if (!own) { img.replaceWith(img.alt || ''); continue; }
      img.src = '/api/raw?' + new URLSearchParams({ project: ctx.c.scope, path: own });
      img.className = 'ag-img';
      img.loading = 'lazy';
      img.title = own;
    }
    for (const pre of frag.querySelectorAll('pre')) {
      const wrap = document.createElement('div');
      wrap.className = 'ag-code';
      pre.replaceWith(wrap);
      wrap.append(pre);
      wrap.insertAdjacentHTML('beforeend', '<button class="tbtn ag-copy" data-ag="copy-code" title="Copy this block" aria-label="Copy this block">Copy</button>');
    }
    if (ctx.root) linkRefs(frag);
    linkKeys(frag, ctx.keys);
    return frag;
  }

  // D-06: a link to a file the workspace does not hold is no link: it loses its underline and says
  // so. there asks once a path (HEAD /api/file, which answers 404 for none) and keeps the answer;
  // a call that failed otherwise leaves the link as it is.
  const there = new Map(); // scope + path → Promise<true | false | null>
  function exists(scope, path) {
    const k = scope + '\u0001' + path;
    if (!there.has(k)) {
      there.set(k, fetch('/api/file?' + new URLSearchParams({ project: scope, path }), { method: 'HEAD' })
        .then(r => (r.ok ? true : r.status === 404 ? false : null), () => null).then(v => { if (v === null) there.delete(k); return v; }));
    }
    return there.get(k);
  }
  function unlinkMissing(a, c, target) {
    const r = wtutil.resolveRef(target, { root: c.root });
    if (!r || !c.scope) return;
    exists(c.scope, r.path).then(ok => {
      if (ok !== false) return;
      a.className = 'ag-ref-gone';
      a.removeAttribute('role');
      delete a.dataset.ref;
      a.title = `No such file here: ${agentutil.refPath(target)}`;
    });
  }

  const keyHTML = key => `<span class="ag-key" role="link" data-key="${esc(key)}" title="Show ${esc(key)}'s details">${esc(key)}</span>`;
  const spansHTML = (text, keys) => agentutil.keySpans(text, keys).map(s => (s.key ? keyHTML(s.key) : esc(s.text))).join('');

  // textNodes are the text nodes of root outside links, code blocks and the references linked already.
  function textNodes(root) {
    const skip = n => (n.parentElement && n.parentElement.closest('a, pre, .ag-ref') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT);
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, { acceptNode: skip });
    const nodes = [];
    for (let n = walker.nextNode(); n; n = walker.nextNode()) nodes.push(n);
    return nodes;
  }

  // linkKeys makes the ticket keys of keys in text links to their details.
  function linkKeys(root, keys) {
    if (!keys || !keys.size) return;
    for (const n of textNodes(root)) {
      if (!agentutil.keySpans(n.data, keys).some(s => s.key)) continue;
      const tpl = document.createElement('template');
      tpl.innerHTML = spansHTML(n.data, keys);
      n.replaceWith(tpl.content);
    }
  }

  // linkRefs makes the file:line references in text links into the workspace's files.
  function linkRefs(root) {
    for (const n of textNodes(root)) {
      const refs = wtutil.findRefs(n.data);
      if (!refs.length) continue;
      let html = '', at = 0;
      for (const r of refs) {
        html += esc(n.data.slice(at, r.start)) + `<span class="ag-ref" role="link" data-ref="${esc(r.target)}" title="Open ${esc(r.target)}">${esc(n.data.slice(r.start, r.end))}</span>`;
        at = r.end;
      }
      const tpl = document.createElement('template');
      tpl.innerHTML = html + esc(n.data.slice(at));
      n.replaceWith(tpl.content);
    }
  }

  // openRef opens a reference of an answer in its workspace, the lines marked.
  function openRef(c, target, at = null) {
    const r = wtutil.resolveRef(target, { root: c.root });
    const ws = workspace();
    if (!r || !ws || ws.root !== c.root) return;
    // D-07: the chat keeps its place as the pane shrinks (a maximized one goes to its dock to show the
    // editor): the message clicked stays where it was, unless that leaves the link clicked out of
    // view, which then shows whole, centred in the transcript
    const from = at && at.closest ? at.closest('.ag-msg') : null, box = from ? from.closest('.ag-msgs') : null;
    const top = from ? from.getBoundingClientRect().top - box.getBoundingClientRect().top : 0;
    const go = () => openFile(r.path, { line: r.a, col: 0, center: true }).then(f => { setMarks(f, [[r.a, r.b]]); revealRange(f, r.a, r.b); recordHistory(true); }).catch(() => CB.notify.fail({ text: `Cannot open ${r.path}` }));
    if (CB.pane && CB.pane.reveal) CB.pane.reveal(go); else { if (typeof revealEditor === 'function') revealEditor(); go(); }
    const anchor = () => {
      if (!from || !from.isConnected || !box.isConnected) return;
      box.scrollTop += from.getBoundingClientRect().top - box.getBoundingClientRect().top - top;
      const b = box.getBoundingClientRect(), l = at.isConnected ? at.getBoundingClientRect() : null;
      if (l && (l.top < b.top || l.bottom > b.bottom)) box.scrollTop += l.top - b.top - (box.clientHeight - l.height) / 2;
    };
    anchor();
    requestAnimationFrame(() => { anchor(); requestAnimationFrame(anchor); });
  }

  // linksHTML is text with what it names linked (agentutil.linkSpans): the ticket keys of keys to
  // their details, as the board's open theirs, pull requests and web addresses to a new tab, as the
  // board opens its pull requests.
  const linksHTML = (text, keys) => agentutil.linkSpans(text, keys).map(s => (s.key ? keyHTML(s.key)
    : s.pr ? `<a class="ag-pr" href="${esc(s.pr)}" target="_blank" rel="noopener" title="${esc(s.pr)}">${esc(s.text)}</a>`
      : s.url ? `<a class="ag-url" href="${esc(s.url)}" target="_blank" rel="noopener noreferrer">${esc(s.url)}</a>` : esc(s.text))).join('');

  // outcomeHTML is what became of a write, its links, and what it made in Jira or on GitHub, the
  // address its outcome ends with, as a link to a new tab.
  function outcomeHTML(text, keys, where) {
    const p = agentutil.outcomeParts(text);
    return `<span>${linksHTML(p.text, keys)}</span>` +
      (p.url ? `<a class="ag-open" href="${esc(p.url)}" target="_blank" rel="noopener noreferrer" title="${esc(`Open ${where === 'GitHub' ? 'on' : 'in'} ${where}: ${p.url}`)}">${ICON.out}</a>` : '');
  }

  // previewEl is the Markdown a write posts (agentutil.actionPreview), rendered as an answer's is,
  // its keys linked; one taller than the fold shows folded under Show all, unless it was unfolded
  // (open), as fitFolds finds once it is laid out.
  function previewEl(pv, ctx, keys, open) {
    const box = div('ag-pv' + (open ? ' open' : ''));
    box.append(div('ag-pv-label', esc(pv.label)));
    const body = div('ag-pv-body ag-md wt-a');
    body.append(markdown(pv.text, { ...ctx, root: '', keys }));
    box.append(body);
    box.insertAdjacentHTML('beforeend', `<button class="ag-pv-more" data-ag="preview" aria-expanded="${open}">${open ? 'Show less' : 'Show all'}</button>`);
    return box;
  }

  // fitFolds marks the previews in root taller than the fold (long), which show folded with Show all
  // until unfolded, by their height as laid out now: once they are drawn, and again whenever the
  // messages' width changes, which reflows them.
  function fitFolds(root) {
    for (const box of root.querySelectorAll('.ag-pv')) {
      const body = box.querySelector('.ag-pv-body');
      const fold = parseFloat(getComputedStyle(body).fontSize) * PREVIEW_FOLD;
      box.classList.toggle('long', body.scrollHeight > fold + 1);
    }
  }

  // unfoldKey names a card's preview among the unfolded: its conversation and its proposal, or the
  // block of an answer still streaming.
  const unfoldKey = (c, card) => `${c.id}:${card.dataset.ref || 'live.' + card.dataset.index}`;

  // togglePreview shows a card's long preview whole, or folds it again.
  function togglePreview(c, b) {
    const card = b.closest('.ag-card'), box = b.closest('.ag-pv');
    if (!c || !card || !box) return;
    const k = unfoldKey(c, card), open = !unfolded.has(k);
    if (open) unfolded.add(k); else unfolded.delete(k);
    box.classList.toggle('open', open);
    b.setAttribute('aria-expanded', String(open));
    b.textContent = open ? 'Show less' : 'Show all';
  }

  // cardEl is a proposal: what it does, its details, and Apply and Dismiss, or what became of it. A
  // write says where it writes, and beside its Apply that it posts there as you, previews the Markdown it posts, names the people, teams and fields it
  // sets and whose pull request it is as Jira and GitHub name them, and links the issues and pull
  // requests it names and what it made; it applies once (agentutil.canApply), shows Applying… while
  // its route runs it, wherever it was asked, and offers no Retry once it failed, since what failed
  // may have gone through in part, and no Apply where it would be refused (agentutil.cardRefusal),
  // saying why, nor while its write got no answer (agentutil.NO_ANSWER).
  function cardEl(seg, ctx) {
    const { c, m, outcomes, live, keys } = ctx;
    const a = seg.action, ref = m ? agentutil.refOf(m.id, seg.index) : '';
    const o = ref ? outcomes.get(ref) : null;
    const state = live ? 'live' : stateOf(c, ref, a);
    const el = div('ag-card');
    el.dataset.state = state;
    if (ref) el.dataset.ref = ref; else el.dataset.index = seg.index;
    const where = agentutil.writeTarget(a);
    const linked = new Set([...keys, ...(ctx.root ? [] : agentutil.actionKeys(a)), ...(o && where ? [agentutil.createdKey(o.text)].filter(Boolean) : [])]);
    const value = v => (where ? linksHTML(v, linked) : esc(v));
    const tipAttr = tip => (tip ? ` title="${esc(tip)}"` : '');
    const item = x => (typeof x === 'string' ? `<li>${value(x)}</li>` : `<li${tipAttr(x.tip)}>${value(x.text)}</li>`);
    const jiraMove = !!ctx.openTodo && ctx.openTodo.has(a.key);
    const rows = agentutil.actionDetails(a, { ...ctx, jiraMove }).map(([k, v, tip]) => `<span class="ag-k">${esc(k)}</span>` +
      (Array.isArray(v) ? `<ol class="ag-v ag-acs">${v.map(item).join('')}</ol>` : `<span class="ag-v"${tipAttr(tip)}>${value(v)}</span>`)).join('');
    const said = text => (where ? outcomeHTML(text, linked, where) : `<span>${esc(text)}</span>`);
    const can = agentutil.canApply(state, a);
    let foot = '';
    switch (state) {
      case 'live': foot = '<span class="ag-out ag-dim">Apply once the answer is complete</span>'; break;
      case 'busy': foot = '<span class="ag-out ag-dim"><span class="ld-spin"></span>Applying…</span>'; break;
      case 'ready': foot = `<button class="tbtn primary" data-ag="apply">${esc(agentutil.applyLabel(a))}</button><button class="tbtn" data-ag="dismiss">Dismiss</button>` +
        (where ? `<span class="ag-out ag-dim ag-as">Posts to ${esc(where)} as you</span>` : ''); break;
      case 'refused': foot = `<span class="ag-out bad">${ICON.warn}<span>${esc(agentutil.cardRefusal(a, ctx))}</span></span><button class="tbtn" data-ag="dismiss">Dismiss</button>`; break;
      case 'unknown': foot = `<span class="ag-out ag-dim">${ICON.warn}<span>${esc(lost.get(c.id + ':' + ref))}</span></span>`; break;
      case 'done': foot = `<span class="ag-out ok">${ICON.ok}${said(o.text || 'Done')}</span>` + (can ? '<button class="tbtn" data-ag="apply">Again</button>' : ''); break;
      case 'failed': foot = `<span class="ag-out bad">${ICON.warn}${said(o.text || 'It failed')}</span>` + (can ? '<button class="tbtn" data-ag="apply">Try again</button>' : '') +
        (where ? '' : '<button class="tbtn" data-ag="dismiss">Dismiss</button>'); break;
      case 'dismissed': foot = '<span class="ag-out ag-dim">Dismissed</span>'; break;
    }
    el.innerHTML = `<div class="ag-card-head"><span class="ag-card-ic">${ACTION_ICON[a.action] || ''}</span><span class="ag-card-title">${linksHTML(agentutil.actionTitle(a, ctx), linked)}</span>` +
      (where ? `<span class="ag-card-to" title="${esc(`Applying it writes to ${where}, as you`)}">${esc(where)}</span>` : '') + '</div>' +
      (rows ? `<div class="ag-rows">${rows}</div>` : '') + `<div class="ag-card-foot">${foot}</div>`;
    const pv = agentutil.actionPreview(a);
    if (pv) el.insertBefore(previewEl(pv, ctx, linked, unfolded.has(unfoldKey(c, el))), el.lastElementChild);
    return el;
  }

  // refusedEl is a proposal the page refused (agentutil.parseAnswer): what it would have done, where
  // it would have written, why in the user's words, which the agent is told with the next question,
  // the proposal as the agent wrote it, folded, and Dismiss alone.
  function refusedEl(seg, ctx) {
    const { c, m, outcomes, live } = ctx;
    const ref = m ? agentutil.refOf(m.id, seg.index) : '';
    const o = ref ? outcomes.get(ref) : null;
    const state = live ? 'live' : o && o.dismissed ? 'dismissed' : 'refused';
    const el = div('ag-card ag-refused');
    el.dataset.state = state;
    if (ref) el.dataset.ref = ref; else el.dataset.index = seg.index;
    const where = agentutil.writeTarget({ action: seg.name });
    const foot = state === 'dismissed' ? '<span class="ag-out ag-dim">Dismissed</span>'
      : `<span class="ag-out bad">${ICON.warn}<span>${esc(seg.error)}</span></span>` + (state === 'refused' && c ? '<button class="tbtn" data-ag="dismiss">Dismiss</button>' : '');
    el.innerHTML = `<div class="ag-card-head"><span class="ag-card-ic">${ACTION_ICON[seg.name] || ICON.warn}</span><span class="ag-card-title">${esc(agentutil.refusedTitle(seg))}</span>` +
      `<span class="ag-card-to" title="The page refused this proposal: applying it does nothing">Refused</span>` +
      (where ? `<span class="ag-card-to" title="${esc(`It would write to ${where}`)}">${esc(where)}</span>` : '') + '</div>' +
      `<details class="ag-raw"><summary>The proposal, as the agent wrote it</summary><pre>${esc(seg.raw)}</pre></details>` +
      `<div class="ag-card-foot">${foot}</div>`;
    return el;
  }

  const toolText = l => wtutil.toolLine(l.name, tilde(l.detail), '', l);

  // toolsEl sums up an answer's tool calls, each listed when opened.
  function toolsEl(tools) {
    const log = agentutil.toolLog(tools);
    const d = document.createElement('details');
    d.className = 'ag-tools';
    d.innerHTML = `<summary>${esc(wtutil.toolSummary(log) || 'Used tools')}</summary>` +
      `<div class="ag-tool-list">${log.map(l => `<div class="wt-line wt-tool" title="${esc(toolText(l))}">${esc(toolText(l))}</div>`).join('')}</div>`;
    return d;
  }

  // errorEl is how a turn that ended short reads (agentutil.turnError): stopped is a quiet line with
  // Continue; a failure one plain sentence with Retry, what the server said folded under Details.
  function errorEl(text, retry) {
    const e = agentutil.turnError(text);
    if (e.quiet) return div('ag-stopped', `<span>${esc(e.text)}</span>` + (retry ? '<button class="tbtn" data-ag="retry" title="Ask the same again">Continue</button>' : ''));
    return div('ag-err', `${ICON.warn}<span class="ag-err-text">${esc(e.text)}${e.details ? `<details class="ag-err-more"><summary>Details</summary><pre>${esc(e.details)}</pre></details>` : ''}</span>`
      + (retry ? '<button class="tbtn" data-ag="retry">Try again</button>' : ''));
  }

  // queuedEl is the message waiting for the answer to end: its words, the chip that says so and
  // Cancel, which puts it back in the field; after a turn that ended short it waits for Send now.
  function queuedEl(q, next) {
    const el = div('ag-asked ag-queued');
    const bubble = div('ag-msg ag-user');
    bubble.textContent = q.text;
    if (q.text) el.append(bubble);
    const thumbs = CB.attach ? CB.attach.thumbsHTML(q.images) : '';
    if (thumbs) el.insertAdjacentHTML('beforeend', thumbs);
    el.insertAdjacentHTML('beforeend', `<div class="ag-queue-line" role="status"><span class="ag-queue-chip">${next === 'hold' ? 'queued · not sent: the answer ended short' : 'queued · sends when the answer ends'}</span>`
      + `${next === 'hold' ? '<button class="tbtn" data-ag="queue-send">Send now</button>' : ''}<button class="tbtn" data-ag="queue-cancel" title="Take it back into the field (Esc)">Cancel</button></div>`);
    return el;
  }
  function flushQueue(c) {
    const q = c && c.queued;
    if (!q || current() !== c || c.running || c.asking) return;
    c.queued = null;
    send(q.text, q.images);
  }
  function cancelQueue(c) {
    const q = c && c.queued;
    if (!q) return;
    c.queued = null;
    if (inputEl) { inputEl.value = [q.text, inputEl.value].filter(Boolean).join('\n\n'); autosize(); }
    putBack(q.images);
    render();
    focusInput();
  }

  const noteEl = text => div('ag-note', esc(text));

  // outcomeLine words an outcome whose proposal no answer shows any more.
  function outcomeLine(m, ctx) {
    const a = agentutil.checkAction(m.action, ctx).action;
    const what = a ? agentutil.actionTitle(a, ctx) : 'a proposal';
    if (m.refused) return `Refused: a proposal — ${m.text}`;
    if (m.dismissed) return `Dismissed: ${what}`;
    if (m.applying) return `Applying: ${what}`;
    return `${m.ok ? 'Applied' : 'Failed'}: ${what}${m.text ? ' — ' + m.text : ''}`;
  }

  // emptyView is a new chat's view: what the agent does where it is (beside the board, beside Today,
  // or in the workspace ws, whose editor shows edit), the agent to pick while the chat may still take
  // another, and the chips. sig changes with what it shows.
  function emptyView(ws, edit) {
    const h = holder(), label = labelOf(h), today = scope === TODAY;
    const chips = agentutil.chips(scope, ws ? { key: ws.key, file: !!(edit && edit.file), selection: !!(edit && edit.from) } : {});
    lastChips = chips;
    const title = ws ? `Ask about ${ws.name}` : today ? 'Ask about your day' : 'Ask about your board';
    const text = agentutil.emptyText(scope, label, { taskSpace: !!(ws && CB.ws && typeof CB.ws.isTask === 'function' && CB.ws.isTask(ws.root)), full: fullAccessOf(h) });
    const sig = [scope, h.agent, title, text, ...chips.map(ch => ch.label || ch.ask)].join('\u0001');
    return {
      sig,
      build: () => div('ag-empty', `<div class="ag-empty-ic">${svg(SPARK, 24)}</div><div class="ag-empty-title">${esc(title)}</div>` +
        `<div class="ag-empty-text">${esc(text)}</div>` +
        `<div class="ag-chips">${chips.map((ch, i) => `<button class="ag-chip${ch.dialog ? ' dialog' : ch.brief ? ' brief' : ''}" data-chip="${i}">` +
          `${ch.dialog ? ICON.plus : ch.brief ? svg(SPARK, 13) : ''}<span>${esc(ch.label || ch.ask)}</span></button>`).join('')}</div>`),
    };
  }

  // renderComposer draws the composer of chat c (null for the new chat), in the workspace ws whose
  // editor shows edit, beside the board or Today without one.
  function renderComposer(c, ws = workspace(), edit = ws && holder() ? editorContext(ws.root) : null) {
    const h = holder(), running = !!(c && c.running), label = labelOf(h), today = !ws && scope === TODAY;
    if (tray) tray.set(h ? h.images : []);
    const busy = uploading();
    sendEl.dataset.ag = running ? 'stop' : 'send';
    sendEl.classList.toggle('stop', running);
    sendEl.title = running ? (c.stopping ? 'Stopping…' : 'Stop the answer') : busy ? 'Send once the images uploaded' : 'Send (Enter)';
    swapIcon(sendEl, running ? ICON.stop : ICON.send);
    sendEl.disabled = running ? !!c.stopping : (!inputEl.value.trim() && !withImages()) || !!off || !h || !!h.asking || busy;
    inputEl.disabled = !!off || !h;
    wholePh = ws ? `Ask about ${ws.name}…` : today ? 'Ask about your day…' : 'Ask about the board…';
    if (fitPlaceholder() && !inputEl.value) autosize();
    inputEl.setAttribute('aria-label', ws ? 'Message to the workspace assistant' : today ? 'Message to the overseer of your day' : 'Message to the board assistant');
    const hint = running ? `${label} is answering; Stop ends the turn` : busy ? 'Uploading the images…' : 'Enter sends · Shift+Enter starts a new line';
    if (CB.motion) CB.motion.text(hintEl, hint, { box: null }); else hintEl.textContent = hint;
    fitHint();
    // the pickers stay in their row with no chat to set (a workspace that is no project yet), disabled,
    // saying why (w127c); access is left out only where a chat cannot act (a question, a briefing)
    agentEl.classList.toggle('hidden', !h);
    const actsAt = !h || (h.kind !== agentutil.QUESTION && h.kind !== 'briefing'), full = !!h && fullAccessOf(h);
    for (const el of [modelEl, effortEl, accessEl]) el.disabled = !h;
    accessEl.classList.toggle('hidden', !actsAt);
    accessEl.classList.toggle('full', full);
    accessEl.setAttribute('aria-pressed', String(full));
    accessEl.title = !h ? NO_PROJECT : full ? `${label} can edit files and run commands here (auto mode). Click to make this chat read-only.`
      : `${label} only reads and proposes here. Click to give this chat full access: edit files and run commands.`;
    setHTML(accessEl, `<span class="ag-access-ic" data-ic="${full ? 'edit' : 'lock'}">${full ? ICON.edit : ICON.lock}</span><span class="ag-pick-v">${!h ? 'Access' : full ? 'Full access' : 'Read-only'}</span>`);
    const att = h && h.attach;
    const ctxText = agentutil.contextLabel(att || edit);
    ctxEl.classList.toggle('hidden', !ctxText);
    ctxEl.title = att ? 'The change goes with your question, in place of what the editor shows'
      : ctxText ? 'What the editor shows goes with your question: the file open, and the lines selected' : '';
    setHTML(ctxEl, !ctxText ? '' : att ? `${ICON.change}<span class="ag-ctx-text">${esc(ctxText)}</span><button class="ag-ctx-x" data-ag="unattach" title="Ask without the change">${ICON.x}</button>`
      : `${ICON.file}<span class="ag-ctx-text">${esc(ctxText)}</span>`);
    if (!h) {
      modelEl.title = effortEl.title = NO_PROJECT;
      setHTML(modelEl, '<span class="ag-pick-k">Model</span><span class="ag-pick-v"></span><span class="chev-d"></span>');
      setHTML(effortEl, '<span class="ag-pick-k">Effort</span><span class="ag-pick-v"></span><span class="chev-d"></span>');
      fitPicks();
      return;
    }
    agentEl.title = `${label} answers in this chat. For another agent, start a new chat (+)`;
    setHTML(agentEl, `${mark(h.agent)}<span class="ag-pick-v">${esc(label)}</span>`);
    modelEl.title = `Model of ${label}'s next turns: ${modelText(h)}`;
    setHTML(modelEl, `<span class="ag-pick-k">Model</span><span class="ag-pick-v">${esc(modelText(h))}</span><span class="chev-d"></span>`);
    effortEl.title = `Effort of ${label}'s next turns: ${h.effort || 'its default'}`;
    setHTML(effortEl, `<span class="ag-pick-k">Effort</span><span class="ag-pick-v">${esc(agentutil.effortLabel(h.effort))}</span><span class="chev-d"></span>`);
    fitPicks();
  }

  // fitEmpty leaves out a new chat's title and words where a word of them is wider than the pane (a
  // workspace's name in a pane 100px wide), rather than draw it past the pane's edge (w125c2); and
  // where they don't fit what shows of the chat in height (wrapped tall in a narrow pane), the words
  // first, then the title, rather than draw them past it to be scrolled to (w127k)
  function fitEmpty() {
    const els = [...msgsEl.querySelectorAll('.ag-empty-title, .ag-empty-text')];
    for (const el of els) {
      el.classList.remove('gone');
      if (el.clientWidth && wbutil.overflows(el)) el.classList.add('gone');
    }
    if (!msgsEl.clientHeight) return;
    for (const el of els.reverse()) {
      if (el.classList.contains('gone') || !el.clientWidth) continue;
      const box = msgsEl.getBoundingClientRect(), top = box.top + msgsEl.clientTop, r = el.getBoundingClientRect();
      if (r.top < top - 0.5 || r.bottom > top + msgsEl.clientHeight + 0.5) el.classList.add('gone');
    }
  }

  // fitPicks fits each of the composer's pickers to the room its row gives it (the row wraps; a picker
  // wider than a whole row shrinks to it): its words whole; else without its key ("Model"); else its
  // value cut where a word ends ("Full…"), else none, its icon and chevron left; never cut inside a word
  // as an ellipsis cuts it (w125c2). Its whole words name it while cut (aria-label); its title says the rest
  function fitPicks() {
    for (const el of [agentEl, modelEl, effortEl, accessEl]) {
      const v = el && el.querySelector('.ag-pick-v');
      if (!v) continue;
      const whole = v.dataset.whole ?? v.textContent, key = el.querySelector('.ag-pick-k');
      v.dataset.whole = whole;
      v.textContent = whole;
      el.classList.remove('nokey');
      el.removeAttribute('aria-label');
      if (!el.clientWidth || !wbutil.overflows(el)) continue;
      if (key) { el.classList.add('nokey'); if (!wbutil.overflows(el)) { el.setAttribute('aria-label', `${key.textContent} ${whole}`); continue; } }
      const words = whole.split(' '), cuts = [...words.slice(0, -1).map((_, i) => `${words.slice(0, words.length - 1 - i).join(' ')}…`), ''];
      for (const t of cuts) { v.textContent = t; if (!wbutil.overflows(el)) break; }
      el.setAttribute('aria-label', [key && key.textContent, whole].filter(Boolean).join(' '));
    }
    fitFoot();
  }

  // fitFoot keeps the composer in the pane docked short and focused: in a narrow pane its pickers stack
  // a line each under the text, taller than the pane leaves it, Send past the pane's foot (w127l: 100px
  // beside the kept sidebar). They give way, the text, Attach and Send left
  function fitFoot() {
    const box = paneEl && $('.ag-box', paneEl), compose = paneEl && $('.ag-compose', paneEl);
    if (!box || !compose) return;
    box.classList.remove('ag-tight');
    if (!paneEl.classList.contains('ag-short') || !box.matches(':focus-within')) return;
    const room = paneEl.getBoundingClientRect().top + paneEl.clientTop + paneEl.clientHeight;
    if (compose.getBoundingClientRect().bottom > room + 0.5) box.classList.add('ag-tight');
  }

  // fitPlaceholder shows the composer's placeholder on one line: whole, else cut where a word ends
  // ("Ask about…", "Ask…"), else none; never wrapped inside a word as a narrow textarea wraps it ("PRO
  // J-12…", w125c), the whole sentence its tooltip while cut. It tells whether the placeholder changed
  function fitPlaceholder() {
    if (!inputEl) return false;
    const was = inputEl.placeholder, cs = getComputedStyle(inputEl);
    const room = inputEl.clientWidth - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0);
    let shown = wholePh;
    if (inputEl.clientWidth > 0) {
      if (!phProbe) { phProbe = document.createElement('span'); phProbe.setAttribute('aria-hidden', 'true'); phProbe.style.cssText = 'position:absolute;left:-9999px;top:0;visibility:hidden;white-space:pre'; }
      if (!phProbe.isConnected) document.body.append(phProbe);
      Object.assign(phProbe.style, { font: cs.font, letterSpacing: cs.letterSpacing });
      const words = wholePh.replace(/…$/, '').split(' ');
      const cuts = [wholePh, ...words.slice(0, -1).map((_, i) => `${words.slice(0, words.length - 1 - i).join(' ')}…`), ''];
      shown = cuts.find(t => { phProbe.textContent = t; return phProbe.getBoundingClientRect().width <= room + 0.01; });
    }
    inputEl.placeholder = shown;
    if (shown !== wholePh) inputEl.title = wholePh; else inputEl.removeAttribute('title');
    return shown !== was;
  }

  function autosize() {
    inputEl.style.height = 'auto';
    inputEl.style.height = Math.min(INPUT_MAX, inputEl.scrollHeight + 2) + 'px';
  }

  function saveDraft() {
    const h = holder();
    if (inputEl && h) h.draft = inputEl.value;
    flushDraft();
  }
  function restoreDraft() {
    if (!inputEl) return;
    const h = holder();
    inputEl.value = (h && h.draft) || '';
    autosize();
  }

  function focusInput() {
    if (inputEl && shown() && !inputEl.disabled) inputEl.focus({ preventScroll: true });
  }

  function sendInput() {
    const c = current(), h = holder();
    const text = inputEl.value;
    if (c && c.running) {
      // D-01: a message typed while the agent answers waits under the stream and goes when the answer ends
      if (uploading()) { toast('Wait for the images to upload'); return; }
      const q = agentutil.queueAdd(c.queued, text, takeImages());
      if (!q || q === c.queued) return;
      c.queued = q;
      inputEl.value = '';
      h.draft = '';
      keepView(viewKey(), { draft: '' });
      autosize();
      render('end');
      return;
    }
    if (!h || (!text.trim() && !withImages() && !uploading())) return;
    if (uploading()) { toast('Wait for the images to upload'); return; }
    const problem = agentutil.questionProblem(text);
    if (problem) { toast(problem, 6000); return; }
    inputEl.value = '';
    h.draft = '';
    if (pendingDraft) { clearTimeout(pendingDraft.timer); pendingDraft = null; }
    keepView(viewKey(), { draft: '' });
    autosize();
    send(text, takeImages());
  }

  // takeImages hands over the composer's uploaded images for the question going now.
  const takeImages = () => (tray ? tray.take() : []);

  // attachImages puts images pasted or dropped on the tab into the composer, for the question its
  // chat asks next.
  const ONLY_IMAGES = 'Only images can be attached';
  // takeFiles attaches the images of the files picked with the paperclip, and says so of the rest.
  function takeFiles(files) {
    const imgs = files.filter(f => /^image\//.test(f.type));
    if (imgs.length < files.length) toast(ONLY_IMAGES);
    if (imgs.length && tray) attachImages(imgs);
  }
  // attachMenu is the paperclip (D-11): in a ticket's workspace a menu of Image… and the ticket's
  // QA captures, as the QA pane lists them; elsewhere the file picker at once.
  const NO_CAPTURES = 'No QA captures yet';
  function attachMenu(anchor) {
    const ws = workspace();
    if (!ws || !ws.key) { fileEl.click(); return; }
    // a quiet row is a label, not an item: it takes no focus and no click (Z7-19)
    const quiet = words => ({ html: `<span class="ag-dim">${esc(words)}</span>`, disabled: true });
    const items = caps => [{ html: 'Image…', action: () => { fileEl.click(); } }, 'sep',
      ...(caps === null ? [quiet('Reading the QA captures…')] : !caps.length ? [quiet(NO_CAPTURES)]
        : [quiet('QA capture'), ...caps.map(c => ({ html: `<span class="ag-cap">${esc(c.name)}</span>`, title: `Attach ${c.name}`, action: () => { attachCapture(c); } }))])];
    if (!menu(anchor, 'attach', () => items(null))) return;
    request('GET', 'artifacts?' + new URLSearchParams({ key: ws.key })).then(r => (r.ok ? agentutil.captureItems(r.json) : []), () => [])
      .then(caps => { if (ourMenu() && menuFirst.dataset.agMenu === 'attach') { showMenu(anchor, items(caps)); menuFirst = $('#menu').firstElementChild; if (menuFirst) menuFirst.dataset.agMenu = 'attach'; } });
  }
  // attachCapture puts a QA capture into the composer as a picture of its own name.
  async function attachCapture(c) {
    try {
      const res = await fetch(c.url);
      if (!res.ok) throw new Error(String(res.status));
      const blob = await res.blob();
      attachImages([new File([blob], c.name, { type: /^image\//.test(blob.type) ? blob.type : 'image/png' })]);
    } catch { CB.notify.fail({ text: `Cannot attach ${c.name}` }); }
  }
  function attachImages(files) {
    const h = holder();
    if (off || !h) { toast(off || NO_PROJECT); return; }
    if (!tray) return;
    tray.set(h.images);
    tray.add(files);
    focusInput();
  }

  // attachFrom shows the Agent tab and puts images pasted or dropped elsewhere on the page (Today's Ask
  // about your day) into its composer once its scope's chats loaded, so they wait for the chat it
  // shows (CB.agent.attach). The words typed beside them in the box they came from (from) move into
  // the composer when its box is empty. It answers whether the tab took them.
  async function attachFrom(files, { from = null } = {}) {
    if (!tray) return false;
    if (CB.rp) CB.rp.show('agent');
    syncScope();
    const p = here();
    if (p) await begin(p);
    if (off || !holder()) { toast(off || NO_PROJECT); return false; }
    const text = from ? from.value.trim() : '';
    if (text && !inputEl.value.trim()) {
      inputEl.value = text;
      from.value = '';
      inputEl.dispatchEvent(new Event('input', { bubbles: true }));
    }
    attachImages(files);
    return true;
  }

  // askAbout asks about a change of a workspace's review tab (CB.agent.askAbout): it shows the
  // workspace's tab and its Agent tab, opens the workspace's chat updated last unless that one
  // answers (else its new chat), attaches the change to the composer and fills it with the
  // question, which goes at once only for send: true with a question of its own. It never
  // overwrites what is typed (Z7-01): with text in the composer it stays on the chat shown, keeps
  // the text, puts a question of its own after it, and sends nothing (composerWith).
  async function askAbout({ workspace: root = '', file = '', from = 0, to = 0, side = 'new', diff = '', question = '', send: now = false } = {}) {
    root = String(root).replace(/(.)\/+$/, '$1');
    if (!root.startsWith('/')) return false;
    const shownWs = CB.ws && CB.ws.active();
    if (CB.ws && (!shownWs || shownWs.path !== root || fixed(scopeNow()))) await CB.ws.open(root, { activate: true });
    if (CB.rp) CB.rp.show('agent');
    syncScope();
    const p = here(), ws = workspace();
    if (!p || !ws || ws.root !== root) { toast(NO_PROJECT); return false; }
    await begin(p);
    await loadList(p);
    const typed = inputEl.value.trim() !== '';
    const latest = p.list[0], id = latest && !latest.running ? latest.id : '';
    if (!typed && (p.openId || '') !== id) openConv(id);
    const h = holder();
    if (!h) return false;
    h.attach = agentutil.changeContext({ file, from, to, side, diff }, root);
    const asked = String(question || '').trim(), q = agentutil.composerWith(inputEl.value, asked || 'Explain this change', !!asked);
    inputEl.value = h.draft = q;
    keepDraft();
    autosize();
    render('end');
    focusInput();
    inputEl.setSelectionRange(q.length, q.length);
    if (now === true && asked && !typed) sendInput();
    return true;
  }

  // fitHint shows the composer's hint whole or not at all (Z7-19): in a narrow dock it would be cut
  // mid-word, and the Send button's tooltip says the same.
  function fitHint() {
    if (!hintEl) return;
    hintEl.classList.remove('cut');
    if (hintEl.clientWidth > 0 && wbutil.overflows(hintEl)) hintEl.classList.add('cut'); // by any part of a pixel (W120b)
  }

  // unattach drops the change the composer's question is about.
  function unattach() {
    const h = holder();
    if (h) h.attach = null;
    render();
    focusInput();
  }

  // ---- new chats asked for from elsewhere: a task's workspace (taskwork.js) starts one with its
  // instructions

  // maximizePanel maximizes the right panel, as its header's button does.
  function maximizePanel() {
    const app = $('#app'), max = $('#rpMax');
    if (app && max && !app.classList.contains('rp-max')) max.click();
  }

  // projectOf waits, at most PROJECT_WAIT, until the workspace at root, shown, is a project the tab
  // can talk about (Workbench lists a new directory once its discovery found it): its project's id,
  // or '' when it is not by then.
  function projectOf(root) {
    const pid = () => { const ws = CB.ws && CB.ws.active(); return ws && ws.path === root && ws.pid ? ws.pid : ''; };
    if (pid()) return Promise.resolve(pid());
    return new Promise(resolve => {
      let timer = 0;
      const offs = [];
      const done = () => { clearTimeout(timer); for (const off of offs) off(); resolve(pid()); };
      offs.push(CB.on('workspace', () => { if (pid()) done(); }), CB.on('projects', () => { if (pid()) done(); }));
      timer = setTimeout(done, PROJECT_WAIT);
    });
  }

  // startChat shows a new chat in the Agent tab, as CB.agent.newChat({scope, ask, images, maximize,
  // agent, model, effort, kind}) asks: of scope, the tab's own by default, else 'board' or 'today'
  // (beside the dashboard, which then shows that view), a workspace's project id or the directory of
  // a workspace, which shows first and may take a while to become a project; with agent, model and
  // effort ('' the agent's default) and kind (question for a question's chat, which reads and
  // explains only); maximize maximizes the panel; ask goes as its first question, with images
  // ([{path, url, type}], uploaded already). With open, the chat of that id shows instead
  // (CB.agent.openIn). It answers whether the chat showed and, when there was a question, whether the
  // chat took it (send): asked, or kept there with Retry.
  async function startChat({ scope: want = '', ask = '', images = [], maximize = false, agent = '', model, effort, kind = '', open = '' } = {}) {
    let target = String(want || '');
    if (target && !fixed(target) && !target.startsWith('/')) {
      const project = S.projects.find(x => x.id === target);
      if (!project) { toast(`No workspace is the project ${target}`); return false; }
      target = project.path;
    }
    if (target.startsWith('/')) {
      const root = target.replace(/(.)\/+$/, '$1'), ws = CB.ws && CB.ws.active();
      if (CB.ws && (!ws || ws.path !== root || fixed(scopeNow()))) await CB.ws.open(root, { activate: true });
      target = await projectOf(root);
      if (!target) { toast(`${root} is no project yet: Workbench lists a new folder within seconds, then ask again`, 6000); return false; }
    } else if (fixed(target)) {
      if (!CB.dash || typeof CB.dash.visible !== 'function' || !CB.dash.visible()) { toast('Show the Dashboard to ask about it'); return false; }
      if (dashView() !== target && typeof CB.dash.setView === 'function') CB.dash.setView(target);
    }
    if (CB.rp) CB.rp.show('agent');
    if (maximize) maximizePanel();
    syncScope();
    const p = here();
    if (!p || (target && scope !== target)) return false;
    await begin(p);
    if (open) {
      if (!p.list.some(s => s.id === open)) await loadList(p);
      if (!p.list.some(s => s.id === open)) { toast('That chat is gone'); return false; }
      openConv(open);
      return true;
    }
    if (agent) pickBlankAgent(p, agent);
    if (model != null || effort != null) pickBlankRun(p, { model, effort });
    p.blank.kind = kind === agentutil.QUESTION ? kind : '';
    openConv('');
    const q = String(ask || '').trim();
    if (!q && !images.length) return true;
    return send(q, images);
  }

  // ---- the day's briefing: a today chat asking "Brief me for today.", one per day (POST
  // /api/agent/briefing), which Brief me, Regenerate and the day's first look at Today ask for

  // briefing is a day's briefing and the agent's spend (GET /api/agent/briefing?day=), of the day
  // Today shows unless day says: null where the agent is off (404); it rejects with the server's words
  // otherwise.
  async function briefing(day = todayDay()) {
    const r = await request('GET', 'agent/briefing?' + new URLSearchParams({ day }));
    if (r.status === 404) return null;
    if (!r.ok || !r.json) throw new Error(wtutil.errorText(r));
    return r.json;
  }

  // brief finds or starts the briefing of the day Today shows ({force, agent, model, effort, auto}):
  // force asks for a new one; agent, model and effort are what it runs on, the Brief menu's pick
  // (today.brief) when none is given, '' a chat's default. It sends the Today page along, then shows
  // the briefing's chat in the Agent tab beside Today, the dashboard switching to Today if it shows
  // the board, and follows its turn; auto, for the briefing the page asks for itself, leaves the
  // panel and the keyboard as they are, the chat waiting in the today scope. It answers {status:
  // 'started' | 'existing' | 'running' | 'off' | 'error', briefing?, error?, auto?}; calls for a day
  // while one is on its way share it, but force. here: Today writes it into its own band, so, as for
  // auto, the panel and the keyboard stay as they are.
  function brief({ force = false, auto = false, here = false, ...pick } = {}) {
    const day = todayDay();
    if (!force && briefs.has(day)) return briefs.get(day);
    const asked = askBriefing(day, force, auto, pick, here).catch(err => ({ status: 'error', error: err.message }))
      .finally(() => { if (briefs.get(day) === asked) briefs.delete(day); });
    if (!force) briefs.set(day, asked);
    return asked;
  }

  // askBriefing is brief's request for day, and what became of it.
  async function askBriefing(day, force, auto, pick, here = false) {
    const run = Object.keys(pick).length ? pick : wtutil.walkPick(store.get('today.brief', null));
    const agent = agentutil.agentOf(run.agent);
    const body = { day, force: !!force, agent, model: agentutil.modelOf(run.model), effort: agentutil.effortOf(agent, run.effort), today: todayContext(), ...(auto ? { auto: true } : {}) };
    const r = await request('POST', 'agent/briefing', body).catch(failed);
    if (r.status === 404) return { status: 'off' };
    const b = r.json && r.json.briefing;
    if (!(r.ok || r.status === 409) || !b || !b.conv) return { status: 'error', error: wtutil.errorText(r), ...(b ? { briefing: b } : {}) };
    await showBriefing(b, auto || here);
    return { status: r.status === 202 ? 'started' : r.status === 409 ? 'running' : 'existing', briefing: b, ...(auto ? { auto: true } : {}) };
  }

  // showBriefing opens a briefing's chat in the today scope and follows its turn: in the Agent tab
  // while the dashboard shows Today, else (and for an automatic one) as the chat the today scope opens
  // on, unless the tab shows another today chat now.
  async function showBriefing(b, auto) {
    const p = place(TODAY), d = CB.dash;
    if (!auto && d && typeof d.visible === 'function' && d.visible() && dashView() !== TODAY && typeof d.setView === 'function') d.setView(TODAY);
    if (!auto && CB.rp && CB.rp.place() === BOARD && dashView() === TODAY) {
      CB.rp.show('agent');
      syncScope();
      await begin(p);
      if (!p.list.some(s => s.id === b.conv)) await loadList(p);
      if (here() === p) { openConv(b.conv, { focus: false }); return; }
    }
    const busyHere = shown() && scope === TODAY && !!p.openId && p.openId !== b.conv;
    if (!busyHere) setOpen(p, b.conv);
    if (p.started) loadList(p);
    await loadConv(b.conv);
    if (p === here() && shown()) render('saved');
  }

  // ---- menus: the chats, the agent, the effort, the model; and renaming

  // menu shows a menu of the tab's at anchor, or hides it when the same one shows already.
  function menu(anchor, kind, items) {
    if (ourMenu() && menuFirst.dataset.agMenu === kind) { hideMenu(); menuFirst = null; return false; }
    showMenu(anchor, items());
    menuFirst = $('#menu').firstElementChild;
    if (menuFirst) menuFirst.dataset.agMenu = kind;
    return true;
  }

  function chatsMenu(anchor) {
    if (menu(anchor, 'chats', chatItems)) loadList().then(() => { if (ourMenu() && menuFirst.dataset.agMenu === 'chats') { showMenu(anchor, chatItems()); menuFirst = $('#menu').firstElementChild; menuFirst.dataset.agMenu = 'chats'; } });
  }

  function chatItems() {
    const p = here(), check = on => `<span class="mcheck">${on ? '✓' : ''}</span>`;
    if (!p) return [{ html: `<span class="mcheck"></span><span class="msub">${esc(NO_PROJECT)}</span>`, action: () => true }];
    const items = p.list.map(s => ({
      html: `${check(s.id === p.openId)}<span class="ag-mi-dot${s.running ? ' on' : ''}"></span>${mark(s.agent)}` +
        `<span class="ag-mi-title">${esc(agentutil.titleOf(s))}</span>` +
        `<span class="msub">${esc([s.kind === agentutil.QUESTION && 'question', s.readOnly && 'read-only', s.model && agentutil.modelName(s.agent, s.model), s.effort, dashutil.relTime(s.updated)].filter(Boolean).join(' · '))}</span>` +
        `<span class="ag-mi-del" title="Delete this chat">${ICON.x}</span>`,
      title: `${agentutil.titleOf(s)}\n${agentutil.agentLabel(s.agent)}, ${agentutil.modelLabel(s.agent, s.model, defaultModel(s.agent))}${s.effort ? ', effort ' + s.effort : ''}`,
      action: e => { if (e.target.closest('.ag-mi-del')) remove(s.id); else openConv(s.id); },
    }));
    if (!items.length) items.push({ html: '<span class="mcheck"></span><span class="msub">No chats yet</span>', action: () => true });
    items.push('sep', current() ? { html: '<span class="mcheck"></span><span>Rename chat…</span>', action: () => { startRename(); } }
      : { html: '<span class="mcheck"></span><span>Rename chat…</span>', disabled: true, desc: 'A new chat has nothing to rename yet', action: () => true });
    if (fixed(scope)) {
      items.push('sep', ...agentutil.sessionItems().map(s => ({ html: `<span class="mcheck"></span><span>${esc(s.label)}</span>`, action: () => { newSession(s.dialog); } })));
    }
    return items;
  }

  // newMenu is the + menu, the one place a chat's agent is picked: a new chat with each agent.
  function newMenu(anchor) {
    menu(anchor, 'new', () => agentutil.AGENTS.map(a => ({
      html: `<span class="mcheck">${ICON.plus}</span>${mark(a)}<span>New chat with ${esc(agentutil.agentLabel(a))}</span><span class="msub">${a === 'claude' ? 'Claude Code' : 'Codex CLI'}</span>`,
      action: () => { newChat(a); },
    })));
  }

  function effortMenu(anchor) {
    const h = holder();
    if (!h) return;
    const check = on => `<span class="mcheck">${on ? '✓' : ''}</span>`;
    menu(anchor, 'effort', () => [
      { html: `${check(!h.effort)}<span>Default</span><span class="msub">${esc(labelOf(h))}'s own</span>`, action: () => { pickEffort(''); } },
      'sep',
      ...agentutil.effortsOf(h.agent).map(e => ({ html: `${check(h.effort === e)}<span>${esc(agentutil.effortLabel(e))}</span>`, action: () => { pickEffort(e); } })),
    ]);
  }

  // modelMenu offers the models of the chat's agent: the default (agent_model or codex_model, else
  // the agent's own), the models offered by name, and a custom model id.
  function modelMenu(anchor) {
    const h = holder();
    if (!h) return;
    const check = on => `<span class="mcheck">${on ? '✓' : ''}</span>`;
    const own = defaults[h.agent].agent ? (h.agent === 'codex' ? 'codex_model' : 'agent_model') : `${labelOf(h)}'s own`;
    menu(anchor, 'model', () => [
      ...agentutil.modelChoices(h.agent, h.model, defaultModel(h.agent)).map(m => ({
        html: `${check(m.on)}<span>${esc(m.label)}</span><span class="msub">${esc(m.sub || (m.id ? '' : own))}</span>`,
        action: () => { pickModel(m.id); },
      })),
      'sep', customModel(id => { pickModel(id); }),
    ]);
  }

  // customModel is the menu item that turns into a box for a model id, as the walkthrough's does:
  // Enter takes one (agentutil.modelOf), Esc closes the menu.
  function customModel(take) {
    return {
      html: '<span class="mcheck"></span><span>Custom model…</span>',
      action: e => {
        const mi = e.currentTarget;
        if (mi.querySelector('input')) return true;
        mi.innerHTML = '<span class="mcheck"></span><input class="wt-model-in" spellcheck="false" autocomplete="off" placeholder="A model id, such as claude-opus-5-5" aria-label="Model id" data-own-keys>';
        const box = mi.querySelector('input');
        box.addEventListener('keydown', ev => {
          if (ev.key === 'Enter') {
            ev.preventDefault();
            const id = agentutil.modelOf(box.value);
            if (id) { hideMenu(); menuFirst = null; take(id); } else box.classList.add('bad');
          } else if (ev.key === 'Escape') { ev.preventDefault(); hideMenu(); menuFirst = null; focusInput(); }
        });
        box.addEventListener('input', () => box.classList.remove('bad'));
        box.focus();
        return true;
      },
    };
  }

  // startRename turns the title in the header into a box: Enter or leaving it renames, Esc does not.
  function startRename() {
    const c = current();
    if (!c || renaming) return;
    renaming = true;
    drawn.delete(barEl);
    barEl.innerHTML = '<input class="ag-rename" maxlength="80" spellcheck="false" aria-label="Chat title" data-own-keys>';
    const box = $('.ag-rename', barEl);
    box.value = agentutil.titleOf(c);
    box.focus();
    box.select();
    let over = false;
    const finish = save => {
      if (over) return;
      over = true;
      renaming = false;
      const t = box.value.replace(/\s+/g, ' ').trim();
      renderBar();
      if (save && t && t !== c.title) rename(c, t);
    };
    box.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); finish(true); focusInput(); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(false); focusInput(); }
    });
    box.addEventListener('blur', () => finish(true));
  }

  // ---- wiring

  function init() {
    barEl = $('#rpAgentBar');
    paneEl = $('#rpAgent');
    if (!barEl || !paneEl) { console.warn('agent: no #rpAgentBar or #rpAgent'); return; }
    paneEl.innerHTML = '<div class="ag-msgs" tabindex="-1"></div><div class="ag-compose" data-own-keys><div class="ag-box">' +
      '<div class="ag-ctx hidden"></div><div class="ag-imgs" aria-label="Images that go with the question"></div>' +
      '<textarea class="ag-input" data-draft-kept rows="1" spellcheck="false" placeholder="Ask about the board…" aria-label="Message to the board assistant"></textarea>' +
      '<div class="ag-box-foot"><button class="ag-clip" data-ag="attach" title="Attach an image or a QA capture (or paste, or drop images here)" aria-label="Attach">' + ICON.clip + '</button><input class="ag-file hidden" type="file" accept="image/*" multiple tabindex="-1" aria-hidden="true">' +
      '<span class="ag-pick ag-agent fixed"></span><button class="ag-pick ag-model" data-ag="model" data-menu></button>' +
      '<button class="ag-pick ag-effort" data-ag="effort" data-menu></button><button class="ag-pick ag-access" data-ag="access"></button><span class="ag-hint"></span><button class="ag-send" data-ag="send"></button></div></div></div>';
    [msgsEl, inputEl, sendEl, hintEl, ctxEl, agentEl, modelEl, effortEl, accessEl] = ['.ag-msgs', '.ag-input', '.ag-send', '.ag-hint', '.ag-ctx', '.ag-agent', '.ag-model', '.ag-effort', '.ag-access']
      .map(s => $(s, paneEl));
    // D-12: docked short, the transcript gets the height: the composer's picker row shows on focus
    const fitShort = () => paneEl.classList.toggle('ag-short', paneEl.clientHeight > 0 && paneEl.clientHeight < agentutil.SHORT_PANE);
    // the placeholder fitted to the composer's room as it changes (its width, its padding as a short pane's
    // focus moves): a placeholder that changed grows or shrinks an empty composer in the next frame, its
    // height no change to the size this observer was told. The pickers are fitted as their row changes
    // too, drawn again where the text keeps its size (docked short under 100px the row shows on focus
    // or as the pane grows tall, the text as wide as before: w126c)
    const fitPh = () => { if (fitPlaceholder() && !inputEl.value) requestAnimationFrame(autosize); requestAnimationFrame(() => { fitPicks(); fitEmpty(); }); };
    if (typeof ResizeObserver === 'function') { new ResizeObserver(fitShort).observe(paneEl); new ResizeObserver(fitHint).observe(hintEl); new ResizeObserver(fitPh).observe(inputEl); new ResizeObserver(() => requestAnimationFrame(fitPicks)).observe($('.ag-box-foot', paneEl)); }
    window.addEventListener('resize', () => { fitShort(); fitHint(); });
    fileEl = $('.ag-file', paneEl);
    fileEl.addEventListener('change', () => { takeFiles([...fileEl.files]); fileEl.value = ''; });
    // D-11: a pasted file that is no image is refused in words, not dropped silently
    inputEl.addEventListener('paste', e => { const fs = [...((e.clipboardData && e.clipboardData.files) || [])]; if (fs.length && !fs.some(f => /^image\//.test(f.type))) { e.preventDefault(); toast(ONLY_IMAGES); } });
    if (CB.attach) {
      tray = CB.attach.tray($('.ag-imgs', paneEl), { changed: () => renderComposer(current()), input: inputEl });
      CB.attach.intercept(inputEl, attachImages, { dropOn: paneEl });
    }

    paneEl.addEventListener('click', e => {
      const c = current();
      const key = e.target.closest('.ag-key');
      if (key) { details(key.dataset.key); return; }
      const ref = e.target.closest('.ag-ref');
      if (ref) { if (c) openRef(c, ref.dataset.ref, ref); return; }
      const chip = e.target.closest('[data-chip]');
      if (chip) {
        const ch = lastChips[+chip.dataset.chip];
        if (ch && ch.ask) { if (uploading()) toast('Wait for the images to upload'); else send(ch.ask, takeImages()); }
        else if (ch && ch.brief) brief(); else if (ch) newSession(ch.dialog);
        return;
      }
      const b = e.target.closest('[data-ag]');
      if (!b || b.disabled) return;
      const card = b.closest('.ag-card');
      switch (b.dataset.ag) {
        case 'send': sendInput(); break;
        case 'stop': stop(c); break;
        case 'retry': retry(c); break;
        case 'copy-code': { const pre = b.parentElement.querySelector('pre'); if (pre && navigator.clipboard) navigator.clipboard.writeText(pre.textContent).then(() => { b.textContent = 'Copied'; setTimeout(() => { b.textContent = 'Copy'; }, 1500); }, () => CB.notify.fail({ text: 'Cannot copy' })); break; }
        case 'queue-cancel': cancelQueue(c); break;
        case 'queue-send': flushQueue(c); break;
        case 'attach': attachMenu(b); break;
        case 'model': modelMenu(b); break;
        case 'effort': effortMenu(b); break;
        case 'access': toggleAccess(); break;
        case 'unattach': unattach(); break;
        case 'walk': walkAnswer(c, b.dataset.m); break;
        case 'preview': togglePreview(c, b); break;
        default: if (card && c && (b.dataset.ag === 'apply' || b.dataset.ag === 'dismiss')) cardAct(c, card.dataset.ref, b.dataset.ag);
      }
    });
    barEl.addEventListener('click', e => {
      const b = e.target.closest('[data-ag]:not(:disabled)');
      if (b && b.dataset.ag === 'new') newMenu(b);
      else if (b && b.dataset.ag === 'chats') chatsMenu(b);
    });
    inputEl.addEventListener('keydown', e => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Enter' && !e.shiftKey && !e.altKey) { e.preventDefault(); sendInput(); }
      else if (e.key === 'Escape' && current() && current().queued && !inputEl.value) { e.preventDefault(); cancelQueue(current()); }
      else if (e.key === 'Escape') { e.preventDefault(); inputEl.blur(); focusMain(); }
      else if (e.key === 'ArrowUp' && !inputEl.value) { // the last question again, as in a shell
        const c = current(), last = c && c.messages.findLast(m => m.role === 'user');
        if (last) { e.preventDefault(); inputEl.value = last.text; autosize(); renderComposer(c); }
      }
    });
    inputEl.addEventListener('input', () => {
      autosize();
      const h = holder();
      if (h) h.draft = inputEl.value;
      keepDraft();
      renderComposer(current());
    });
    msgsEl.addEventListener('scroll', () => {
      clearTimeout(scrollTimer);
      scrollTimer = setTimeout(keepScroll, KEEP_DELAY);
    }, { passive: true });
    // a narrower panel makes a preview taller; one grown taller shows a new chat's words again (the
    // container query on its height hides them docked short), fitted in the next frame: the composer
    // can keep its size meanwhile, so its observer is no cue (w127h)
    if (typeof ResizeObserver === 'function') new ResizeObserver(() => { fitFolds(msgsEl); requestAnimationFrame(fitEmpty); }).observe(msgsEl);
    addEventListener('pagehide', () => { flushDraft(); keepScroll(); });

    CB.rpTabs.agent = {
      show() {
        syncScope();
        loadModels();
        const p = here();
        if (p) begin(p);
        render('saved');
      },
      hide() {
        flushDraft();
        keepScroll();
        if (ourMenu()) hideMenu();
      },
    };
    CB.on('rpanel', d => { if (d && d.tab === 'agent' && (d.via === 'strip' || d.via === 'tab')) focusInput(); });
    CB.on('dashboard', () => { if (shown()) schedule(); }); // the board's keys and the workspaces' tickets
    CB.on('dash-view', () => { if (shown()) schedule(); }); // the scope follows the dashboard's view: Today's or the board's chats
    CB.on('workspace', () => { if (shown()) schedule(); });
    CB.on('attachments', () => { if (shown()) schedule(); }); // answers show the images of the attachments folder once it is known
    for (const name of ['active', 'caret']) CB.on(name, () => { if (shown() && !fixed(scope)) schedule(); }); // what a question takes of the editor
    addEventListener('focus', () => {
      if (!shown()) return;
      loadList();
      const c = current();
      if (c && !c.running && !c.asking) loadConv(c.id);
    });
    CB.help.push(['Enter / Shift+Enter', 'In the Agent tab: send / new line (↑ in an empty box: the last question)']);
  }

  init();
  window.CB.agent = {
    // conversations lists the chats of a workspace this page knows of, newest first: {id, title}
    conversations: root => [...convs.values()].filter(c => c.root && c.root === root && !c.readOnly)
      .sort((a, b) => String(b.updated || '').localeCompare(String(a.updated || ''))).map(c => ({ id: c.id, title: c.title || 'Chat' })),
    // open shows the Agent tab where the panel is, with a chat of its scope, '' the new one
    open: id => { if (CB.rp) CB.rp.show('agent'); if (id !== undefined) openConv(id); },
    // newChat shows the new chat of the Agent tab's scope, with agent ('claude' or 'codex') if given;
    // given {scope, ask, images, maximize, agent, model, effort, kind} instead, the new chat of that
    // scope (a workspace by its directory or project id, 'board' or 'today'), the panel maximized if
    // asked, of kind question for a question's chat, ask its first question, with images uploaded
    // already ([{path, url, type}]); it answers whether the chat showed (and took the question: asked,
    // or kept there with Retry)
    newChat: opts => {
      if (opts && typeof opts === 'object') return startChat({ ...opts, open: '' });
      if (CB.rp) CB.rp.show('agent');
      newChat(opts);
      return Promise.resolve(true);
    },
    // openIn shows a chat of a scope, {scope, id, maximize}: a workspace's, by its directory or
    // project id, shows first, the panel maximized if asked; it answers whether the chat showed
    openIn: ({ scope = '', id = '', maximize = false } = {}) => (id ? startChat({ scope, open: id, maximize }) : Promise.resolve(false)),
    // ask asks a question in the Agent tab's scope: in the chat it shows, or in a new chat while that
    // one answers, or with {cards: true}, a question whose answer is to be a card, while it is a
    // question's; it answers whether the tab took it
    ask: (text, opts) => askHere(text, opts),
    // attach puts images pasted or dropped elsewhere into the composer, {from}: the box they came from,
    // whose text moves with them into an empty composer; it answers whether the tab took them
    attach: attachFrom,
    // askAbout asks the workspace's agent about a change of its review tab, {workspace, file, from,
    // to, side, diff, question?, send?}: the composer is filled ("Explain this change" without a
    // question) and the change attached; it sends at once only for send: true with a question
    askAbout,
    // brief finds or starts the day's briefing, {force, agent, model, effort, auto, here}, and
    // briefing(day) reads it with the agent's spend (null where the agent is off)
    brief, briefing,
    // stopRun stops the turn a chat runs, by its id (Today's Stop on a briefing being written)
    stopRun: id => request('POST', 'agent/stop', { id }).catch(failed),
  };
})();
