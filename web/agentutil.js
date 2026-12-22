'use strict';
// agentutil.js: pure helpers of the Agent tab (agent.js): the agents a chat talks to, their models
// and efforts (wtutil's, which the walkthrough shares), an empty chat's chips, the actions the agent
// proposes in cb-action blocks, about the board, about the day beside Today, about a workspace or in a
// question's chat, whose answers offer a walkthrough of their code too (finding, checking and wording
// them), and why the page refuses a proposal, in the words its card shows and the agent is told; a
// message to a ticket's session (sentOutcome); the writes to Jira and GitHub the board's, Today's, a
// workspace's and a question's agents propose
// (the route each asks, naming its card, the Markdown it posts, what its card names by the names Jira
// and GitHub give, why its card offers no Apply, what an outcome tells the agent of it, and what its
// card links), what became of them, how a conversation's last turn ended,
// what an answer cost, its title and an answer's topic, the ticket keys in answers, what a workspace's editor shows or the
// change a question is about, and what the page keeps of its chats across reloads. No DOM or app.js
// state, so the node tests load it; the browser sees it as the global agentutil.

const agentutil = (() => {
  const du = typeof dashutil !== 'undefined' ? dashutil : require('./dashutil.js');
  const wu = typeof wtutil !== 'undefined' ? wtutil : require('./wtutil.js');
  const P = typeof wbprofile !== 'undefined' ? wbprofile : require('./profile.js');
  const ST = typeof stackutil !== 'undefined' ? stackutil : typeof require === 'function' ? require('./stackutil.js') : null;
  const { TODO, TICKET_STATUSES, EFFORTS, REVIEW_EFFORTS, PLAN_EFFORTS, PLANNERS, PLANNER_EFFORTS, CODEX_EFFORTS } = du;
  const KEY = /^[A-Z][A-Z0-9]+-[0-9]+$/;
  // An item of today's list, as tasks.go makes its id.
  const TASK_ID = /^t[0-9a-f]{8}$/;
  // The scopes of no workspace, each with chats of its own: the board, and Today, whose agent is the
  // overseer of the day.
  const BOARD = 'board', TODAY = 'today';
  const FIXED = [BOARD, TODAY];
  // The kind of a question's chats, Ask a question's (agent.go's agentKindQuestion), which read and
  // explain only: they propose nothing, and each answer offers a walkthrough of its code.
  const QUESTION = 'question';
  // The lanes a started session may move its ticket to.
  const START_LANES = ['research', 'implementing', 'verifying'];
  const MAX_EXTRA = 8 << 10;      // the extra instructions of a ticket session, as the server takes them
  const MAX_TEXT = 16 << 10;      // a no-ticket item's guidance
  const TASK_MAX = 500;           // characters of an item of today's list, as POST /api/today/tasks takes it
  const NUDGE_MAX = 16 << 10;     // bytes of a message to a ticket's session, as tickets.go takes it (ticketMessageMax)
  const TODAY_MAX = 16 << 10;     // bytes of the Today page a question takes along, as agent.go takes it
  const TITLE_MAX = 80;           // characters of a title made of a question, as agent.go cuts it
  const DETAIL_MAX = 240;         // characters of a long field on a card
  const PATH_MAX = 1024;          // characters of a path an action names
  const LINE_MAX = 1e7;
  const SELECTION_MAX = 8 << 10;  // bytes of the selected text a question takes, as agent.go cuts it
  const QUESTION_MAX = 8 << 10;   // bytes of a question, trimmed, as agent.go takes it
  const DIFF_MAX = 64 << 10;      // bytes of a change's diff a question sends; agent.go cuts it at SELECTION_MAX, saying so
  const VIEWS_MAX = 100;          // chats whose draft or scroll the page keeps, those written last
  const TICKET_KEYS = /(^|[^A-Za-z0-9-])([A-Z][A-Z0-9]+-[0-9]+|nt-[a-z0-9]+(?:-[a-z0-9]+)*)(?![A-Za-z0-9])/g;
  // A pull request on GitHub, the only address open_pr opens.
  const GITHUB_PR = /^https:\/\/github\.com\/[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+\/pull\/[0-9]+$/;
  // The actions that only open or show something for the user to go on with: applying one again does
  // no harm.
  const VIEWS = ['clean_up', 'open_ticket', 'attach', 'prefill_new_session', 'open_file', 'open_review', 'open_pr', 'show_on_board'];
  // What the board shows for each filter show_on_board names.
  const FILTER_TITLES = { waiting: 'sessions waiting for you', turn: 'sessions at your turn', working: 'working sessions' };
  // The agents a chat talks to, and what each takes, as agent.go checks them (wtutil).
  const { AGENTS, agentOf, agentLabel, effortsOf, effortOf, effortLabel, modelsOf, modelOf, modelName, modelLabel, modelChoices } = wu;
  // The writes to Jira and GitHub, each by the route of Workbench's that makes it (POST /api/…).
  const WRITE_ROUTES = {
    jira_create: 'jira/create', jira_update: 'jira/update', jira_transition: 'jira/transition', jira_comment: 'jira/comment', jira_link: 'jira/link',
    gh_pr_comment: 'github/pr/comment', gh_pr_ready: 'github/pr/ready', gh_pr_reviewers: 'github/pr/reviewers', gh_pr_edit: 'github/pr/edit',
    gh_run_rerun: 'github/run/rerun', gh_pr_review: 'github/pr/review',
  };
  const WRITES = Object.keys(WRITE_ROUTES);
  // What the routes take of a write, as jirawrite.go and ghwrite.go check it.
  const SUMMARY_MAX = 255;         // characters of a Jira summary
  const JIRA_TEXT_MAX = 32 << 10;  // bytes of a Jira description or comment
  const GH_TEXT_MAX = 64 << 10;    // bytes of a GitHub body
  const NAME_MAX = 100;            // characters of a name: an issue type, priority, status, sprint or link type
  const LABEL_MAX = 255, LABELS_MAX = 20;      // characters of a Jira label, and labels at once
  const GH_LABEL_MAX = 50, GH_LABELS_MAX = 10; // characters of a GitHub label, and labels at once
  const REVIEWERS_MAX = 10;                    // reviewers asked or removed at once
  const FIELDS_MAX = 20, FIELD_BYTES = 2 << 10, FIELD_DEPTH = 4; // custom fields at once, bytes of one's value as JSON, and how deep it nests
  const PR_TITLE_MAX = 256;        // characters of a pull request's title
  const PR_NUMBER_MAX = 2 ** 31 - 1; // a pull request's number
  const POINTS_MAX = 1000;         // story points
  const SUMMARY_SHOWN = 100;       // characters of a summary a card's title shows, cut after a word
  // What an outcome tells the agent of its action (POST /api/agent/applied), well within agent.go's
  // agentMaxAction, which a 64 KiB body escaped as JSON could pass, and an outcome refused then
  // would go with every question after, each refused: the action, its long texts cut to EXCERPT_MAX
  // bytes, else what names it. agent.go cuts its texts again as it tells the agent (agentShortAction).
  const OUTCOME_ACTION_MAX = 3500, EXCERPT_MAX = 400, NAME_KEEP = 160;
  const LONG_TEXTS = ['description', 'body', 'comment'];
  const JIRA_PROJECT = /^[A-Z][A-Z0-9]{1,31}$/;
  // A Jira Cloud account ID as a read gives one: 0123456789abcdef01234567, or 123456:00000000-….
  const ACCOUNT_ID = /^[A-Za-z0-9]{1,64}(?::[A-Za-z0-9-]{1,64})?$/;
  // An Atlassian team: its ID, a UUID, or its ARI, as config.go's teamRe takes jira_team.
  const TEAM = /^(ari:cloud:identity::team\/)?[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
  const CUSTOM_FIELD = /^customfield_[0-9]{1,12}$/;
  // The name of an issue type, a priority or a link type: letters, digits, spaces, dots,
  // underscores, hyphens and apostrophes, a letter or a digit first.
  const JIRA_NAME = /^[\p{L}\p{N}][\p{L}\p{N} ._'-]*$/u;
  const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
  // A GitHub login (and an owner): letters, digits and hyphens, a letter or a digit first, at most 39,
  // as ghwrite.go takes one, legacy logins too; a repo's name; and a team's slug, which a reviewer may
  // be as ORG/SLUG.
  const GH_LOGIN = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/;
  const GH_REPO = /^[A-Za-z0-9._-]{1,100}$/;
  const GH_TEAM = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/;
  const REVIEW_EVENTS = ['approve', 'request_changes', 'comment'];
  // What a card links in its words: web addresses, pull requests named OWNER/REPO#N, and ticket keys.
  const LINKS = /(https?:\/\/[^\s<>"'`]*[^\s<>"'`.,;:!?)\]}])|(?<![\w./#-])([A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100})#([0-9]{1,10})(?![\w#])|(?<![A-Za-z0-9-])([A-Z][A-Z0-9]+-[0-9]+|nt-[a-z0-9]+(?:-[a-z0-9]+)*)(?![A-Za-z0-9])/g;

  const str = v => (v == null ? '' : String(v));
  const list = v => (Array.isArray(v) ? v : []);
  const label = status => P.statusLabel(status);
  const clip = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
  const oneLine = s => str(s).split(/\s+/).filter(Boolean).join(' ');
  const baseName = p => str(p).slice(str(p).lastIndexOf('/') + 1);
  const bytes = s => new TextEncoder().encode(s).length;
  const inWorkspace = ctx => !!(ctx && ctx.scope && !FIXED.includes(ctx.scope));
  const inToday = ctx => !!ctx && ctx.scope === TODAY;

  // prName names a pull request by its repo and number, api#175; its address when it is no PR's.
  function prName(url) {
    const r = du.prRef(url);
    return r.number ? `${r.repo}#${r.number}` : str(url);
  }

  // ---- chips

  // boardChips are the board's empty chat's chips: questions to ask, the Jira mismatches while Jira is
  // on, and the New Ticket Session dialog to open at once, its No ticket side while a ticket tool keeps
  // the ledger a new item goes in.
  const boardChips = () => [
    { ask: 'What needs my attention?' },
    { dialog: 'jira', label: 'New ticket session…' },
    ...(P.feature('ticketTool') ? [{ dialog: 'local', label: 'New no-ticket item…' }] : []),
    ...(P.feature('jira') ? [{ ask: 'Explain the Jira mismatches' }] : []),
    { ask: "What's blocked or stale?" },
  ];

  // sessionItems are the chat menu's ways to start ticket work beside the board, the dialog side each
  // opens: New Ticket Session…, and New No-Ticket Item… while a ticket tool keeps the ledger it goes in.
  const sessionItems = () => [{ dialog: 'jira', label: 'New ticket workspace…' }, ...(P.feature('ticketTool') ? [{ dialog: 'local', label: 'New no-ticket item…' }] : [])];

  // todayChips are the empty chat's chips beside Today: the day's briefing (CB.agent.brief), and
  // questions about the day, its pull requests while GitHub is on.
  const todayChips = () => [
    { brief: true, label: 'Brief me for today' },
    { ask: 'Plan my day' },
    { ask: 'What did I do yesterday?' },
    ...(P.feature('github') ? [{ ask: 'Which PRs need me?' }] : []),
    { ask: 'How is my work in progress doing?' },
    { ask: "What's stuck?" },
  ];

  // chips are an empty chat's chips: the board's, Today's, or a workspace's (ws {key, file,
  // selection}): its changes, its ticket when it has one, the file open and the lines selected when
  // there are.
  function chips(scope, ws = {}) {
    if (inToday({ scope })) return todayChips();
    if (!inWorkspace({ scope })) return boardChips();
    const out = [{ ask: 'Summarize my changes' }, { ask: 'Review my changes' }];
    if (ws.key) out.push({ ask: `What's left on ${ws.key}?` });
    if (ws.file) out.push({ ask: 'Explain this file' });
    if (ws.selection) out.push({ ask: 'Explain the selection' });
    return out;
  }

  // emptyText is what a new chat says its agent, named label, reads and does: beside the board, beside
  // Today, or in a workspace (ws: {taskSpace}), Jira and GitHub among what it reads while each is on,
  // but in a task space, whose agent proposes no change there; a chat with full access (ws.full)
  // acts on what it is asked (fullText).
  function emptyText(scope, label, ws = {}) {
    const reach = [P.feature('jira') && 'Jira', P.feature('github') && 'GitHub'].filter(Boolean);
    if (ws.full) return fullText(scope, label, ws.taskSpace ? [] : reach);
    if (inWorkspace({ scope })) {
      const more = ws.taskSpace ? [] : reach;
      return `${label} reads ${andList(["the workspace's changes", 'its ticket', 'the file you have open', ...more])}, and proposes actions as cards${more.length ? ', there too' : ''}. ` +
        'Nothing changes until you apply one.';
    }
    if (inToday({ scope })) {
      return `${label} reads ${andList(['your day', 'the board', ...reach])}, tells you how your day stands and proposes what to do as cards. ` +
        'Nothing changes until you apply one.';
    }
    // the ledger and its plans stay one item of the list where both Jira and GitHub follow them
    const files = reach.length > 1 ? ['the ledger and the plans behind it'] : ['the ledger', 'the plans behind it'];
    return `${label} reads ${andList(['the board', ...files, ...reach])}, and proposes changes as cards, there too. Nothing changes until you apply one.`;
  }

  // fullText is what a new chat with full access says its agent does: it sees what its place shows
  // and does what it is asked, and Read-only keeps it to answers.
  function fullText(scope, label, reach) {
    const sees = inWorkspace({ scope }) ? ["the workspace's changes", 'its ticket', 'the file you have open']
      : inToday({ scope }) ? ['your day', 'the board'] : ['the board', 'the ledger', 'the plans behind it'];
    return `${label} sees ${andList([...sees, ...reach])}, and does what you ask: it edits files and runs commands here, ` +
      'and asks before anything others would see. Make the chat Read-only to keep it to answers and cards.';
  }

  // ---- checking an action

  // The fields' checks: each answers the value as the action keeps it, or undefined when it is bad,
  // and says what it takes (what, worded as it is read where it names the profile's example), in the
  // words a refused proposal's card and the agent read, else why a value is bad (why). A workspace's
  // paths are checked against its root (ctx).
  const says = (check, what, why) => Object.defineProperty(Object.assign(check, why ? { why } : {}), 'what', { get: typeof what === 'function' ? what : () => what });
  // example is the profile's example of a Jira key, {issueKey, project}, which the checks name.
  const example = () => P.get().examples || P.DEFAULTS.examples;
  const kib = n => (n >= 1024 ? `${n >> 10} KiB` : `${n} bytes`);
  const key = says(v => {
    const s = str(v).trim();
    if (du.isNoTicketKey(s)) return s;
    return KEY.test(s.toUpperCase()) ? s.toUpperCase() : undefined;
  }, () => `a ticket's key: a Jira key such as ${example().issueKey}, or a no-ticket item's nt-…`);
  const oneOf = values => says(v => (values.includes(v) ? v : undefined), `one of ${values.join(', ')}`);
  const model = says(v => (typeof v === 'string' && du.validModel(v.trim()) ? v.trim() : undefined), "a model's name");
  const text = max => says(v => (typeof v === 'string' && new TextEncoder().encode(v).length <= max ? v.trim() : undefined), `text of at most ${kib(max)}`);
  const title = says(v => {
    const s = oneLine(v);
    return typeof v === 'string' && s && [...s].length <= du.NO_TICKET_LIMITS.title ? s : undefined;
  }, `one line of at most ${du.NO_TICKET_LIMITS.title} characters`);
  const criteria = says(v => {
    const lines = du.criteriaLines(Array.isArray(v) ? v.filter(x => typeof x === 'string').join('\n') : typeof v === 'string' ? v : '');
    const lim = du.NO_TICKET_LIMITS;
    return lines.length <= lim.criteria && lines.every(c => [...c].length <= lim.criterion) ? lines : undefined;
  }, `at most ${du.NO_TICKET_LIMITS.criteria} acceptance criteria of at most ${du.NO_TICKET_LIMITS.criterion} characters each`);
  const bool = says(v => (typeof v === 'boolean' ? v : undefined), 'true or false');
  const lineNo = says(v => {
    const n = typeof v === 'string' && /^\d+$/.test(v.trim()) ? +v : v;
    return Number.isInteger(n) && n > 0 && n <= LINE_MAX ? n : undefined;
  }, 'a line number');
  const path = says((v, ctx) => workspacePath(v, ctx && ctx.root), 'a path inside the workspace');
  // An item of today's list: one line of at most TASK_MAX characters, white space single spaces, as
  // the server keeps it.
  const taskText = says(v => {
    const s = oneLine(v);
    return typeof v === 'string' && s && [...s].length <= TASK_MAX ? s : undefined;
  }, `one line of at most ${TASK_MAX} characters`);
  const taskId = says(v => (typeof v === 'string' && TASK_ID.test(v.trim()) ? v.trim() : undefined), "a task's id from TASK.md's footer, such as t3f9a01cb");
  const prURL = says(v => (typeof v === 'string' && du.isPRURL(v.trim()) ? v.trim() : undefined), "a pull request's address");
  const githubPR = says(v => (typeof v === 'string' && GITHUB_PR.test(v.trim()) ? v.trim() : undefined), "a pull request's address on GitHub, https://github.com/OWNER/REPO/pull/N");
  // A message to a ticket's session: the text whole, trimmed, of at most NUDGE_MAX bytes.
  const nudgeText = says(v => {
    const s = typeof v === 'string' ? v.trim() : '';
    return s && bytes(s) <= NUDGE_MAX ? s : undefined;
  }, `text of at most ${kib(NUDGE_MAX)}`);

  // The checks of the writes' fields. A value given to twg or gh as an option's argument never starts
  // with a hyphen, which would read as another option.
  const plain = v => !!v && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
  const control = s => /[\0-\x1f\x7f]/.test(s);
  // quoted shows a value in a reason as JSON, cut to QUOTED_MAX characters.
  const QUOTED_MAX = 80;
  const quoted = v => { const s = str(JSON.stringify(v)); return [...s].length > QUOTED_MAX ? [...s].slice(0, QUOTED_MAX - 1).join('') + '…' : s; };
  const jiraKey = says(v => {
    const s = typeof v === 'string' ? v.trim().toUpperCase() : '';
    return KEY.test(s) ? s : undefined;
  }, () => `a Jira key such as ${example().issueKey}`);
  const project = says(v => {
    const s = typeof v === 'string' ? v.trim().toUpperCase() : '';
    return JIRA_PROJECT.test(s) ? s : undefined;
  }, () => `a Jira project's key, such as ${example().project}`);
  // line is one line of at most NAME_MAX characters, its white space single spaces: a status or a
  // sprint, a number for its ID; jiraName the name of an issue type, a priority or a link type
  // (JIRA_NAME).
  const line = says(v => {
    const raw = Number.isInteger(v) && v >= 0 ? String(v) : typeof v === 'string' ? v : '';
    const s = control(raw) ? '' : oneLine(raw);
    return s && [...s].length <= NAME_MAX && !s.startsWith('-') ? s : undefined;
  }, `one line of at most ${NAME_MAX} characters, not starting with a hyphen`);
  const jiraName = says(v => { const s = line(v); return s && JIRA_NAME.test(s) ? s : undefined; }, 'a name of letters, digits, spaces, dots, dashes and apostrophes');
  // oneLineOf is one line of at most max characters, its white space, line breaks too, single
  // spaces, and no other control character: a summary, a pull request's title.
  const oneLineOf = max => says(v => {
    const s = oneLine(v);
    return typeof v === 'string' && s && [...s].length <= max && !control(s) ? s : undefined;
  }, `one line of at most ${max} characters`);
  // markdownOf is a text to post, trimmed, of at most max bytes, with no NUL.
  const markdownOf = max => says(v => {
    const s = typeof v === 'string' ? v.trim() : '';
    return s && bytes(s) <= max && !s.includes('\0') ? s : undefined;
  }, `text, not blank, of at most ${kib(max)}`);
  const parentOf = clear => says(v => (clear && typeof v === 'string' && v.trim().toLowerCase() === 'none' ? 'none' : jiraKey(v)),
    () => `a Jira key such as ${example().issueKey}${clear ? ', or none' : ''}`);
  // assignee is you (me), nobody (none) or a Jira account ID, as a read of the agent's found it.
  const assignee = says(v => {
    const s = typeof v === 'string' ? v.trim() : '';
    if (['me', 'none'].includes(s.toLowerCase())) return s.toLowerCase();
    return ACCOUNT_ID.test(s) ? s : undefined;
  }, 'me, none or a Jira account ID a read gave');
  // teamOf is jira_team's team (default), a team's ID or ARI, or none to clear it where clear.
  const teamOf = clear => says(v => {
    const s = typeof v === 'string' ? v.trim() : '';
    if (s === 'default' || (clear && s === 'none')) return s;
    return TEAM.test(s) ? s : undefined;
  }, clear ? "default (jira_team's team), none or a team's ID" : "default (jira_team's team) or a team's ID");
  // labelsOf is a list of at most max labels, or one label alone, of kind (LABEL_KINDS), each once.
  const labelsOf = (kind, max) => {
    const k = LABEL_KINDS[kind];
    const bad = s => (!s ? 'be empty' : s.startsWith('-') ? 'start with a hyphen' : k.bad(s));
    return says(v => {
      const items = typeof v === 'string' ? [v] : Array.isArray(v) ? v : null;
      if (!items || items.length > max) return undefined;
      const out = [];
      for (const x of items) {
        const s = typeof x === 'string' ? x.trim() : '';
        if (bad(s)) return undefined;
        if (!out.includes(s)) out.push(s);
      }
      return out;
    }, `${k.name} labels: ${k.what}, at most ${max}`, v => {
      const items = typeof v === 'string' ? [v] : Array.isArray(v) ? v : [];
      if (items.length > max) return `${items.length} ${k.name} labels at once: at most ${max}`;
      const x = items.find(x => typeof x !== 'string' || bad(x.trim()));
      return x === undefined || typeof x !== 'string' ? `${k.name} labels are text: ${quoted(v)}` : `${k.name} labels can't ${bad(x.trim())}: ${quoted(x)}`;
    });
  };
  // What a label of each kind may not be: a Jira label holds no white space, a GitHub label no quote,
  // and a label of either no comma, which joins them, nor a control character, C1's too, as the
  // routes refuse them; '' for one that is right.
  const labelControl = s => /[\0-\x1f\x7f-\x9f]/.test(s);
  const LABEL_KINDS = {
    jira: { name: 'Jira', what: 'single words without commas, none starting with a hyphen',
      bad: s => (/\s/.test(s) ? 'hold spaces' : /,/.test(s) ? 'hold commas' : labelControl(s) ? 'hold control characters' : [...s].length > LABEL_MAX ? `be longer than ${LABEL_MAX} characters` : '') },
    github: { name: 'GitHub', what: 'text without commas or quotes, none starting with a hyphen',
      bad: s => (/,/.test(s) ? 'hold commas' : /"/.test(s) ? 'hold quotes' : labelControl(s) ? 'hold control characters' : [...s].length > GH_LABEL_MAX ? `be longer than ${GH_LABEL_MAX} characters` : '') },
  };
  // depthOf is how deep a JSON value nests its lists and objects: 0 for a scalar.
  const depthOf = v => (v !== null && typeof v === 'object' ? 1 + Math.max(0, ...Object.values(v).map(depthOf)) : 0);
  // fields are custom fields by their IDs, {customfield_12345: value}, as the type's create-metadata
  // names them: each value JSON other than null, of at most FIELD_BYTES and FIELD_DEPTH levels.
  const fields = says(v => {
    if (!plain(v)) return undefined;
    const entries = Object.entries(v);
    const ok = entries.length <= FIELDS_MAX && entries.every(([k, x]) => CUSTOM_FIELD.test(k) && x !== null && bytes(JSON.stringify(x)) <= FIELD_BYTES && depthOf(x) <= FIELD_DEPTH);
    return ok ? v : undefined;
  }, `custom fields by the IDs create-metadata gives, customfield_<number>, at most ${FIELDS_MAX}, each value JSON of at most ${kib(FIELD_BYTES)}`);
  // due is a day, YYYY-MM-DD, or none to clear it.
  const due = says(v => {
    const s = typeof v === 'string' ? v.trim() : '';
    if (s === 'none') return s;
    const m = DAY.exec(s), d = m && new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
    return d && d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3] ? s : undefined;
  }, 'a date, YYYY-MM-DD, or none');
  const points = says(v => {
    const n = typeof v === 'string' && /^\d+(\.\d+)?$/.test(v.trim()) ? +v : v;
    return typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= POINTS_MAX ? n : undefined;
  }, `a number of story points from 0 to ${POINTS_MAX}`);
  // repo is a GitHub repository, OWNER/NAME.
  const repo = says(v => {
    const s = typeof v === 'string' ? v.trim() : '';
    const [owner, rest, more] = s.split('/');
    return more === undefined && GH_LOGIN.test(owner) && GH_REPO.test(rest || '') && rest !== '.' && rest !== '..' ? s : undefined;
  }, 'a GitHub repository, OWNER/REPO');
  // countOf is a pull request's number or a run's ID: a positive integer of at most max.
  const countOf = (max, what) => says(v => {
    const n = typeof v === 'string' && /^\d{1,16}$/.test(v.trim()) ? +v : v;
    return Number.isSafeInteger(n) && n > 0 && n <= max ? n : undefined;
  }, what);
  const prNumber = countOf(PR_NUMBER_MAX, "a pull request's number"), runID = countOf(Number.MAX_SAFE_INTEGER, "a workflow run's ID, as gh run list gives it");
  // reviewers are GitHub logins, an @ before one dropped, or teams, ORG/SLUG, each once.
  const reviewers = says(v => {
    const items = typeof v === 'string' ? [v] : Array.isArray(v) ? v : null;
    if (!items || items.length > REVIEWERS_MAX) return undefined;
    const out = [];
    for (const x of items) {
      const s = typeof x === 'string' ? x.trim().replace(/^@/, '') : '';
      const [who, slug, more] = s.split('/');
      if (!GH_LOGIN.test(who) || more !== undefined || (slug !== undefined && !GH_TEAM.test(slug))) return undefined;
      if (!out.some(o => o.toLowerCase() === s.toLowerCase())) out.push(s);
    }
    return out;
  }, `GitHub logins or teams, ORG/SLUG, at most ${REVIEWERS_MAX}`);
  const reviewEvent = says(v => {
    const s = typeof v === 'string' ? v.trim().toLowerCase().replace(/[-\s]+/g, '_') : '';
    return REVIEW_EVENTS.includes(s) ? s : undefined;
  }, 'approve, request_changes or comment');

  // workspacePath checks a path an action names against the workspace at root: one from the root, or
  // an absolute one inside it, that stays inside; answered from the root, or undefined.
  function workspacePath(v, root) {
    if (typeof v !== 'string') return undefined;
    const s = v.trim();
    if (!s || s.length > PATH_MAX || /[\0\r\n]/.test(s)) return undefined;
    const r = str(root).replace(/\/+$/, '');
    let p = wu.normPath(s);
    if (p.startsWith('/')) {
      if (!r || !p.startsWith(r + '/')) return undefined;
      p = p.slice(r.length + 1);
    }
    return p && p !== '..' && !p.startsWith('../') ? p : undefined;
  }

  // PLAN_SPECS are the plan options of a ticket session's start: the plan effort, the planner and its
  // effort, the effort checked against its planner's once the fields are read (plannerProblem).
  const PLAN_SPECS = [['plan', oneOf(PLAN_EFFORTS)], ['planner', oneOf(PLANNERS)], ['planner_effort', oneOf(CODEX_EFFORTS)]];

  // SPECS are the actions agentSystemPrompt (agent.go) describes, each with its fields: [name, check,
  // required]; WORKSPACE_SPECS those agentWorkspacePrompt describes, TODAY_SPECS those of
  // agentTodayPrompt, the overseer's beside Today, QUESTION_SPECS those of agentQuestionPrompt, a
  // question's, and TASK_SPACE_SPECS those of agentTaskSpacePrompt, a task space's agent's. The writes
  // to Jira and GitHub (WRITE_SPECS) and a message to a ticket's session (nudge_session) are the
  // board's, Today's, a workspace's and a question's alike.
  const SPECS = {
    start_ticket: [['key', key, true], ['lane', oneOf(START_LANES)], ['model', model], ['effort', oneOf(EFFORTS)], ['review', oneOf(REVIEW_EFFORTS)],
      ...PLAN_SPECS, ['extra', text(MAX_EXTRA)]],
    start_no_ticket: [['title', title, true], ['acs', criteria], ['guidance', text(MAX_TEXT)], ['model', model], ['effort', oneOf(EFFORTS)],
      ['review', oneOf(REVIEW_EFFORTS)], ...PLAN_SPECS, ['start', bool]],
    set_status: [['key', key, true], ['status', oneOf(TICKET_STATUSES), true]],
    refresh: [],
    clean_up: [['key', key, true]],
    archive: [['key', key, true]],
    open_ticket: [['key', key, true]],
    attach: [['key', key, true]],
    prefill_new_session: [['mode', oneOf(['jira', 'local'])], ['key', key], ['title', title], ['acs', criteria], ['guidance', text(MAX_TEXT)],
      ['model', model], ['effort', oneOf(EFFORTS)], ['review', oneOf(REVIEW_EFFORTS)], ...PLAN_SPECS, ['extra', text(MAX_EXTRA)]],
    nudge_session: [['key', key, true], ['text', nudgeText, true]],
    jira_create: [['project', project, true], ['type', jiraName, true], ['summary', oneLineOf(SUMMARY_MAX), true], ['description', markdownOf(JIRA_TEXT_MAX)],
      ['parent', parentOf(false)], ['assignee', assignee], ['priority', jiraName], ['labels', labelsOf('jira', LABELS_MAX)], ['team', teamOf(false)], ['fields', fields]],
    jira_update: [['key', jiraKey, true], ['summary', oneLineOf(SUMMARY_MAX)], ['description', markdownOf(JIRA_TEXT_MAX)], ['assignee', assignee], ['priority', jiraName],
      ['add_labels', labelsOf('jira', LABELS_MAX)], ['remove_labels', labelsOf('jira', LABELS_MAX)], ['parent', parentOf(true)], ['team', teamOf(true)], ['due', due], ['sprint', line],
      ['story_points', points]],
    jira_transition: [['key', jiraKey, true], ['to', line, true], ['comment', markdownOf(JIRA_TEXT_MAX)]],
    jira_comment: [['key', jiraKey, true], ['body', markdownOf(JIRA_TEXT_MAX), true]],
    jira_link: [['key', jiraKey, true], ['target', jiraKey, true], ['type', jiraName, true]],
    gh_pr_comment: [['repo', repo, true], ['number', prNumber, true], ['body', markdownOf(GH_TEXT_MAX), true]],
    gh_pr_ready: [['repo', repo, true], ['number', prNumber, true]],
    gh_pr_reviewers: [['repo', repo, true], ['number', prNumber, true], ['add', reviewers], ['remove', reviewers]],
    gh_pr_edit: [['repo', repo, true], ['number', prNumber, true], ['title', oneLineOf(PR_TITLE_MAX)], ['body', markdownOf(GH_TEXT_MAX)],
      ['add_labels', labelsOf('github', GH_LABELS_MAX)], ['remove_labels', labelsOf('github', GH_LABELS_MAX)]],
    gh_run_rerun: [['repo', repo, true], ['run', runID, true]],
    gh_pr_review: [['repo', repo, true], ['number', prNumber, true], ['event', reviewEvent, true], ['body', markdownOf(GH_TEXT_MAX)]],
  };
  const WRITE_SPECS = Object.fromEntries(WRITES.map(name => [name, SPECS[name]]));
  const WORKSPACE_SPECS = {
    open_file: [['path', path, true], ['line', lineNo]],
    open_review: [['path', path, true]],
    set_status: SPECS.set_status,
    attach: SPECS.attach,
    refresh: SPECS.refresh,
    nudge_session: SPECS.nudge_session,
    ...WRITE_SPECS,
  };
  const QUESTION_SPECS = {
    open_file: WORKSPACE_SPECS.open_file,
    nudge_session: SPECS.nudge_session,
    ...WRITE_SPECS,
  };
  // The Board's chips, and 'turn', which a session started before they became one names still.
  const BOARD_FILTERS = [...du.FILTER_STATES, 'turn'];
  const TODAY_SPECS = {
    ...Object.fromEntries(Object.entries(SPECS).filter(([name]) => name !== 'archive')),
    add_task: [['text', taskText, true], ['ticket', key], ['pr', prURL]],
    open_pr: [['url', githubPR, true]],
    show_on_board: [['filter', oneOf(BOARD_FILTERS)], ['key', key]],
  };
  const TASK_SPACE_SPECS = {
    open_file: WORKSPACE_SPECS.open_file,
    add_task: TODAY_SPECS.add_task,
    task_done: [['id', taskId, true]],
  };

  // specsOf are the actions of a chat's scope: a question's chat's (ctx.question), a task space's
  // (ctx.taskSpace), another workspace's, Today's or the board's.
  const specsOf = ctx => (ctx && ctx.question ? QUESTION_SPECS : inWorkspace(ctx) ? (ctx.taskSpace ? TASK_SPACE_SPECS : WORKSPACE_SPECS) : inToday(ctx) ? TODAY_SPECS : SPECS);

  // writeOff names the system an action writes to while Workbench has it off (the profile's jira and
  // github features), which no card then offers; '' for any other action.
  function writeOff(action) {
    if (!Object.hasOwn(WRITE_ROUTES, action)) return '';
    const jira = action.startsWith('jira_');
    return P.feature(jira ? 'jira' : 'github') ? '' : jira ? 'Jira' : 'GitHub';
  }

  // LEDGER_ACTIONS are the actions the ticket tool carries out, writing the ledger: none is offered
  // while there is no ticket tool, and start_ticket moves its ticket to no lane then.
  const LEDGER_ACTIONS = ['start_no_ticket', 'set_status', 'clean_up', 'archive'];

  // checkAction checks a proposed action: {action}, with the fields of its kind only, keys as the
  // ledger writes them (Jira keys upper case, nt- keys lower case), or {error} saying what is wrong,
  // in the words a refused proposal's card shows and the agent is told. The actions are those of the
  // chat's scope (ctx.scope): the board's, Today's (beside Today, which add to today's list, open a
  // pull request, message a ticket's session or show the board, and never archive), or in a
  // workspace's chat (ctx {scope, root, key, taskSpace}: its project's id, its directory, its ticket
  // and whether it is a task space) the workspace's: its paths are from its root and stay inside, its
  // ticket's actions are about its ticket only, and its writes to Jira and GitHub and its message to a
  // ticket's session, any ticket's, are the board's; a question's, a workspace's too, opens its files,
  // sends a message and writes as a workspace's does; a
  // task space's open its files, add to today's list and check its task off. A New Ticket Session to fill in is a no-ticket item's (mode local)
  // when it has a title but no key, else a Jira ticket's; the board to show is filtered or at a
  // ticket, not both. A field left empty, an empty list or object too, is none; a write must change
  // something (writeProblem), and goes to Jira or GitHub only while that is on (writeOff).
  function checkAction(raw, ctx = {}) {
    if (!plain(raw)) return { error: 'The proposal is not one JSON object' };
    const specs = specsOf(ctx);
    const spec = Object.hasOwn(specs, raw.action) ? specs[raw.action] : null;
    if (!spec) return { error: `Workbench offers no action ${quoted(raw.action ?? null)} in this chat` };
    const off = writeOff(raw.action);
    if (off) return { error: `Workbench offers no action ${quoted(raw.action)} in this chat: ${off} is off here` };
    if (LEDGER_ACTIONS.includes(raw.action) && !P.feature('ticketTool')) return { error: `Workbench offers no action ${quoted(raw.action)} in this chat: the ticket tool is off here` };
    const a = { action: raw.action };
    for (const [field, check, required] of spec) {
      const v = raw[field];
      if (v == null || v === '' || (Array.isArray(v) && !v.length) || (plain(v) && !Object.keys(v).length)) {
        if (required) return { error: `It has no ${quoted(field)}, which it needs: ${check.what}` };
        continue;
      }
      const ok = check(v, ctx);
      if (ok === undefined) return { error: check.why ? check.why(v) : `${field} ${quoted(v)} is not ${check.what}` };
      a[field] = ok;
    }
    if (inWorkspace(ctx) && !Object.hasOwn(WRITE_ROUTES, a.action) && a.action !== 'nudge_session' && a.key && a.key !== ctx.key) return { error: ctx.key ? `${a.key} is not this workspace's ticket, ${ctx.key}` : 'This workspace has no ticket' };
    if (a.action === 'show_on_board' && !a.filter === !a.key) return { error: a.key ? 'It shows the board at a ticket or filtered, not both' : 'It names no ticket or filter to show' };
    if (a.action === 'prefill_new_session') a.mode = a.mode || (a.title && !a.key ? 'local' : 'jira');
    if (a.action === 'start_ticket' && !P.feature('ticketTool')) delete a.lane; // the move to a lane is the ticket tool's
    const why = plannerProblem(a) || writeProblem(a);
    return why ? { error: why } : { action: a };
  }

  // plannerProblem says what is wrong with a planner's effort its start names: one with no planner, or
  // the session, which plans at its own, or one its planner lacks (ultra for fable); '' for none.
  function plannerProblem(a) {
    if (!a.planner_effort) return '';
    const levels = PLANNER_EFFORTS[a.planner];
    if (!levels) return `planner_effort ${quoted(a.planner_effort)} takes a planner, fable or codex: the session plans at its own effort`;
    return levels.includes(a.planner_effort) ? '' : `planner_effort ${quoted(a.planner_effort)} is not one of ${a.planner}'s: ${levels.join(', ')}`;
  }

  // The fields of an update and of a pull request's edit that change something.
  const UPDATES = ['summary', 'description', 'assignee', 'priority', 'add_labels', 'remove_labels', 'parent', 'team', 'due', 'sprint', 'story_points'];
  const PR_EDITS = ['title', 'body', 'add_labels', 'remove_labels'];

  // writeProblem says what is wrong with a write whose fields are each right: one that changes
  // nothing, adds and removes the same label or reviewer, makes an issue its own parent or links it
  // to itself, a create setting its team by both team and the Team field (the profile's
  // jira_fields.team, unchecked without one), or a review requesting changes or commenting with
  // nothing to say; '' for none.
  function writeProblem(a) {
    const same = (x, y) => x.toLowerCase() === y.toLowerCase();
    const both = (add, remove, eq = (x, y) => x === y) => list(remove).find(r => list(add).some(x => eq(x, r)));
    let twice;
    switch (a.action) {
      case 'jira_create': {
        const field = (P.get().jira || {}).teamField || '';
        return field && a.team && a.fields && Object.hasOwn(a.fields, field) ? `It sets the team twice, by team and by the Team field, ${field}: name it once` : '';
      }
      case 'jira_update':
        if (!UPDATES.some(f => Object.hasOwn(a, f))) return 'The update changes nothing: it names no field to change';
        if (a.parent === a.key) return `${a.key} can't be its own parent`;
        twice = both(a.add_labels, a.remove_labels);
        return twice ? `It adds and removes the label ${twice}` : '';
      case 'jira_link': return a.key === a.target ? `${a.key} can't be linked to itself` : '';
      case 'gh_pr_reviewers':
        if (!a.add && !a.remove) return 'It names no reviewer to ask or to stop asking';
        twice = both(a.add, a.remove, same);
        return twice ? `It asks ${twice} for a review and stops asking them` : '';
      case 'gh_pr_edit':
        if (!PR_EDITS.some(f => Object.hasOwn(a, f))) return 'The edit changes nothing: it names no title, description or label';
        twice = both(a.add_labels, a.remove_labels);
        return twice ? `It adds and removes the label ${twice}` : '';
      case 'gh_pr_review':
        if (a.body) return '';
        return a.event === 'request_changes' ? 'A review that requests changes needs a comment saying what to change' : a.event === 'comment' ? 'A review comment needs its text' : '';
    }
    return '';
  }

  // ACTION_WORDS name what each action would do, for the card of a proposal the page refused.
  const ACTION_WORDS = {
    start_ticket: 'Start a ticket session', start_no_ticket: 'Create a no-ticket item', set_status: 'Move a ticket', refresh: 'Refresh the board',
    clean_up: 'Clean up a ticket', archive: 'Archive a ticket', open_ticket: "Show a ticket's details", attach: "Attach to a ticket's session",
    prefill_new_session: 'Open the New ticket workspace dialog', add_task: "Add to today's list", open_pr: 'Open a pull request', nudge_session: "Send a message to a ticket's session",
    show_on_board: 'Show the board', open_file: 'Open a file', open_review: "Open a file's review", task_done: "Check a task off today's list",
    jira_create: 'Create a Jira issue', jira_update: 'Update a Jira issue', jira_transition: 'Move a Jira issue', jira_comment: 'Comment on a Jira issue',
    jira_link: 'Link two Jira issues', gh_pr_comment: 'Comment on a pull request', gh_pr_ready: 'Mark a pull request ready for review',
    gh_pr_reviewers: "Change a pull request's reviewers", gh_pr_edit: 'Edit a pull request', gh_run_rerun: "Rerun a run's failed jobs", gh_pr_review: 'Review a pull request',
  };

  // refusedTitle names a proposal the page refused (a 'refused' segment): what it would have done.
  const refusedTitle = seg => (Object.hasOwn(ACTION_WORDS, seg.name) ? ACTION_WORDS[seg.name] : seg.name ? `The action ${quoted(seg.name)}` : 'A proposal');

  // ---- finding the actions in an answer

  const OPEN = /^ {0,3}(`{3,}|~{3,})[ \t]*([^\s`]*)[^`]*$/;
  const CLOSE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;

  // sentOutcome is how a message to key's session went, {ok, text}, by the answer r of POST
  // /api/tickets/message as agent.js's request gives it: typed into its claude, idle or at work, or its
  // conversation resumed on it; else why it did not go, which Retry tries again. A message typed whose
  // Enter failed counts as gone, as Retry would type it twice.
  function sentOutcome(key, r) {
    const j = (r && r.json) || {};
    if (r && r.status === 409 && j.error === 'not-entered') return { ok: true, text: `Typed into ${j.name || key + "'s session"}, but its Enter failed: press Enter in its terminal` };
    if (r && r.ok && j.ok) {
      if (j.mode === 'resumed') return { ok: true, text: `Resumed ${key}'s conversation in ${j.name} on the message` };
      return { ok: true, text: j.working ? `Sent to ${j.name}, which runs it once its turn ends` : `Sent to ${j.name}` };
    }
    const why = {
      waiting: `${j.name || key + "'s claude"} waits for an answer (${j.detail || 'input'}): answer it, then try again`,
      busy: j.detail || `${key}'s claude takes no message right now`,
      external: `${j.detail || `claude runs ${key} outside Workbench's terminals`}: paste the message there yourself`,
      'no-session': `${key} has no Claude session or conversation to send it to`,
      'no-directory': j.detail || `the directory of ${key}'s conversation is gone`,
      submitting: `${j.detail || 'another prompt is being sent to it'}: try again in a moment`,
    }[r && r.status === 409 ? j.error : ''];
    if (why) return { ok: false, text: why.charAt(0).toUpperCase() + why.slice(1) };
    if (r && r.status === 404) return { ok: false, text: `${key} is not in the ledger: nothing was sent` };
    return { ok: false, text: `Not sent: ${(j && j.error) || (r && r.text) || 'no answer'}` };
  }

  // parseAnswer splits an answer into what it shows: Markdown {kind: 'md', text}, and each cb-action
  // block as {kind: 'action', index, action}, index counting every cb-action block of the answer,
  // which a proposal's ref names. A block that is not one JSON object of an action of the chat's
  // scope (ctx, as checkAction takes it) is {kind: 'refused', index, raw, parsed, name, error}: what
  // the agent wrote, as it parsed, the action it names and why the page refused it. Fences of other code
  // are left alone, cb-action inside them too. While an answer streams, a cb-action block not closed
  // yet is {kind: 'pending'} and ends it; once it is done, a last block left open counts as closed.
  function parseAnswer(answer, { streaming = false, ...ctx } = {}) {
    const lines = str(answer).split(/\r?\n/);
    const out = [];
    let md = [], index = 0;
    const flush = () => {
      if (md.some(l => l.trim())) out.push({ kind: 'md', text: md.join('\n') });
      md = [];
    };
    for (let i = 0; i < lines.length; i++) {
      const m = OPEN.exec(lines[i]);
      if (!m) { md.push(lines[i]); continue; }
      const fence = m[1];
      let j = i + 1;
      for (; j < lines.length; j++) {
        const c = CLOSE.exec(lines[j]);
        if (c && c[1][0] === fence[0] && c[1].length >= fence.length) break;
      }
      if (m[2].toLowerCase() !== 'cb-action') {
        md.push(...lines.slice(i, j + 1));
        i = j;
        continue;
      }
      if (j >= lines.length && streaming) {
        flush();
        out.push({ kind: 'pending', index });
        return out;
      }
      const body = lines.slice(i + 1, j);
      let parsed;
      try { parsed = JSON.parse(body.join('\n')); } catch { /* refused: not JSON */ }
      const checked = checkAction(parsed, ctx);
      if (checked.action) {
        flush();
        out.push({ kind: 'action', index, action: checked.action });
      } else {
        flush();
        out.push({ kind: 'refused', index, raw: body.join('\n'), parsed, name: plain(parsed) && typeof parsed.action === 'string' ? parsed.action : '', error: checked.error });
      }
      index++;
      i = j;
    }
    flush();
    return out;
  }

  // actionAt is the action of an answer's cb-action block index, null when that block is none.
  function actionAt(answer, index, ctx = {}) {
    const seg = parseAnswer(answer, ctx).find(s => s.kind === 'action' && s.index === index);
    return seg ? seg.action : null;
  }

  // ---- wording an action

  const at = a => (a.line ? `${a.path}:${a.line}` : a.path);
  // article is the article before a project's key: an before a vowel.
  const article = word => (/^[AEIOU]/i.test(word) ? 'an' : 'a');
  // andList words names as a list: "alice", "alice and bob", "a, b and c".
  const andList = xs => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}` : xs.join(''));
  // cutWords cuts s to at most n characters after a word, saying so with an ellipsis.
  function cutWords(s, n) {
    const chars = [...s];
    if (chars.length <= n) return s;
    let cut = chars.slice(0, n - 1).join('');
    const sp = cut.lastIndexOf(' ');
    if (chars[n - 1] !== ' ' && sp > cut.length / 2) cut = cut.slice(0, sp);
    return cut.replace(/[ ,.;:]+$/, '') + '…';
  }
  // ghName names a write's pull request, acme/api#175; prOfAction is its address, '' for none.
  const ghName = a => `${a.repo}#${a.number}`;
  const prOfAction = a => (a && a.repo && a.number ? `https://github.com/${a.repo}/pull/${a.number}` : '');
  const runURL = a => `https://github.com/${a.repo}/actions/runs/${a.run}`;
  // targetInfo is what the page read of what a write to GitHub writes to (ctx.targetOf, GET
  // /api/github/target: {repo, known, pr?}, {pending} or {error}), undefined where nothing reads it.
  const targetInfo = (a, ctx) => (ctx && typeof ctx.targetOf === 'function' && a.action.startsWith('gh_') ? ctx.targetOf(a.repo, a.number || 0) : undefined);
  // prInfo is the pull request a write names as the page read it: its row, {pending} or {error};
  // undefined for none read, or none to read.
  function prInfo(a, ctx) {
    const t = targetInfo(a, ctx);
    return !t || !a.number ? undefined : t.pending || t.error ? t : t.pr;
  }
  // whose names whose a review's pull request is, "alice's " or "your own ", once read.
  const whose = (a, ctx) => {
    const p = prInfo(a, ctx);
    return !p || p.pending || p.error ? '' : p.viewerDidAuthor ? 'your own ' : p.author ? `${p.author}'s ` : '';
  };
  const labelsPhrase = (sign, ls) => `${sign} label${ls.length > 1 ? 's' : ''} ${ls.join(', ')}`;
  // How a link of the types whose names are no verb reads from the issue's side, as Jira words it.
  const LINK_PHRASES = { relates: 'relates to', duplicate: 'duplicates', cloners: 'clones' };
  const linkPhrase = type => LINK_PHRASES[type.toLowerCase()] || type.toLowerCase();

  // namesQuery is what a Jira write's card asks GET /api/jira/names to name: the account it assigns,
  // the team it sets, default being jira_team's, and for a create setting custom fields its project
  // and type; null for nothing to name.
  function namesQuery(a) {
    if (a.action !== 'jira_create' && a.action !== 'jira_update') return null;
    const q = {};
    if (a.assignee && !['me', 'none'].includes(a.assignee)) q.account = a.assignee;
    if (a.team && a.team !== 'none') q.team = a.team;
    if (a.action === 'jira_create' && a.fields) Object.assign(q, { project: a.project, type: a.type });
    return Object.keys(q).length ? q : null;
  }
  // namesInfo is what the page read of the names a card shows (ctx.namesOf: {accounts, teams,
  // fields}, {pending} or {error}), undefined where nothing reads them.
  const namesInfo = (a, ctx) => {
    const q = namesQuery(a);
    return q && ctx && typeof ctx.namesOf === 'function' ? ctx.namesOf(q) : undefined;
  };
  // shortID is an ID cut for a card, its whole in the row's tip.
  const shortID = id => (id.length > 8 ? id.slice(0, 4) + '…' : id);
  // nameOf is the name Jira gives a person or a team (kind accounts or teams) by its ID, as the page
  // read it; '' for none read.
  const nameOf = (names, kind, id) => (names && !names.pending && !names.error && names[kind] && str(names[kind][id])) || '';
  // assigneeWords says who a write assigns: you, nobody (the project's default for a new issue), or
  // the account by its name once read, its ID in the tip, pending meanwhile; by its ID where nothing
  // reads names.
  function assigneeWords(id, names, created) {
    if (id === 'me') return ['you'];
    if (id === 'none') return [created ? "the project's default" : 'nobody'];
    if (!names) return [id];
    if (names.pending) return ['Naming it in Jira…', id];
    return [nameOf(names, 'accounts', id) || `an account Workbench could not name (${shortID(id)})`, id];
  }
  // teamWords says which team a write sets: jira_team's, by its name once read, or saying Workbench
  // refuses it where the board says jira_team is not set (ctx.jiraTeam false); a team by its name
  // once read, its ID in the tip; none. Where nothing reads names, it says which by its ID.
  function teamWords(team, names, ctx) {
    if (team === 'none') return ['none'];
    if (team === 'default' && ctx.jiraTeam === false) return ["jira_team's, which is not set: Workbench refuses it"];
    const tip = team === 'default' ? "jira_team's team" : team;
    if (!names) return [team === 'default' ? "jira_team's team" : team];
    if (names.pending) return ['Naming it in Jira…', tip];
    const unnamed = team === 'default' ? "jira_team's team, which Workbench could not name" : `a team Workbench could not name (${shortID(team)})`;
    return [nameOf(names, 'teams', team) || unnamed, tip];
  }
  // fieldWords says a custom field as create-metadata names it, and its value: an option by its
  // value or its name, or by its ID the name the field gives it; other values as JSON. Its ID and
  // value as written are its tip.
  function fieldWords(id, v, names) {
    const field = names && !names.pending && !names.error && names.fields ? names.fields[id] : undefined;
    const one = x => (plain(x) ? str(x.value || x.name || (x.id && field && field.values && field.values[x.id]) || JSON.stringify(x))
      : typeof x === 'string' ? x : JSON.stringify(x));
    const value = Array.isArray(v) ? v.map(one).join(', ') : one(v);
    return { text: `${(field && field.name) || id}: ${value}`, tip: `${id}: ${typeof v === 'string' ? v : JSON.stringify(v)}` };
  }

  // jiraChanges words what an update changes, in its fields' order: "priority High", "+ label ui",
  // "assign to Alice Example" once the page read the name (names).
  function jiraChanges(a, names) {
    const out = [];
    const known = (kind, id, words) => nameOf(names, kind, id) && words + nameOf(names, kind, id);
    if (Object.hasOwn(a, 'summary')) out.push('summary');
    if (Object.hasOwn(a, 'description')) out.push('description');
    if (a.assignee) out.push(a.assignee === 'me' ? 'assign to you' : a.assignee === 'none' ? 'unassign' : known('accounts', a.assignee, 'assign to ') || 'assignee');
    if (a.priority) out.push(`priority ${a.priority}`);
    if (a.add_labels) out.push(labelsPhrase('+', a.add_labels));
    if (a.remove_labels) out.push(labelsPhrase('−', a.remove_labels));
    if (a.parent) out.push(a.parent === 'none' ? 'no parent' : `parent ${a.parent}`);
    if (a.team) out.push(a.team === 'none' ? 'no team' : known('teams', a.team, 'team ') || (a.team === 'default' ? "jira_team's team" : 'team'));
    if (a.due) out.push(a.due === 'none' ? 'no due date' : `due ${a.due}`);
    if (a.sprint) out.push(a.sprint === 'none' ? 'no sprint' : `sprint ${a.sprint}`);
    if (Object.hasOwn(a, 'story_points')) out.push(`${a.story_points} story point${a.story_points === 1 ? '' : 's'}`);
    return out;
  }

  // prChanges words what a pull request's edit changes.
  function prChanges(a) {
    const out = [];
    if (a.title) out.push('title');
    if (a.body) out.push('description');
    if (a.add_labels) out.push(labelsPhrase('+', a.add_labels));
    if (a.remove_labels) out.push(labelsPhrase('−', a.remove_labels));
    return out;
  }

  // reviewersTitle words a change of a pull request's reviewers.
  function reviewersTitle(a) {
    if (!a.remove) return `Ask ${andList(a.add)} to review ${ghName(a)}`;
    if (!a.add) return `Remove ${andList(a.remove)} from the reviewers of ${ghName(a)}`;
    return `Change the reviewers of ${ghName(a)}: + ${a.add.join(', ')}, − ${a.remove.join(', ')}`;
  }

  // actionTitle says in a line what applying an action does, in a chat of ctx's scope: a review
  // names whose pull request it reviews once the page read it (ctx.targetOf), an update the person
  // and the team it sets (ctx.namesOf).
  function actionTitle(a, ctx = {}) {
    switch (a.action) {
      case 'start_ticket': return `Start a session for ${a.key}` + (a.lane ? ` and move it to ${label(a.lane)}` : '');
      case 'start_no_ticket': return `Create the no-ticket item “${a.title}”` + (a.start === false ? ` and put it in ${P.laneName(TODO)}` : ' and start its session');
      case 'set_status': return `Move ${a.key} to ${label(a.status)}`;
      case 'refresh': return 'Refresh the board';
      case 'clean_up': return `Clean up ${a.key}`;
      case 'archive': return `Archive ${a.key}`;
      case 'open_ticket': return `Show ${a.key}'s details`;
      case 'attach': return inWorkspace(ctx) ? `Show ${a.key}'s session in the terminal` : `Open ${a.key} and its terminal`;
      case 'prefill_new_session': return a.mode === 'local' ? `New no-ticket item${a.title ? ` “${a.title}”` : ''}` : `New ticket session${a.key ? ' for ' + a.key : ''}`;
      case 'open_file': return `Open ${at(a)}`;
      case 'open_review': return `Review ${a.path}`;
      case 'add_task': return `Add to today's list: “${a.text}”`;
      case 'task_done': return "Check this task off today's list";
      case 'open_pr': return `Open ${prName(a.url)} on GitHub`;
      case 'nudge_session': return `Send a message to ${a.key}'s session`;
      case 'show_on_board': return a.key ? `Show ${a.key} on the board` : `Show the board filtered to ${FILTER_TITLES[a.filter]}`;
      case 'jira_create': return `Create ${article(a.project)} ${a.project} ${a.type}: ${cutWords(a.summary, SUMMARY_SHOWN)}`;
      case 'jira_update': return `Update ${a.key}: ${jiraChanges(a, namesInfo(a, ctx)).join(', ')}`;
      case 'jira_transition': return `Move ${a.key} to ${a.to} in Jira`;
      case 'jira_comment': return `Comment on ${a.key}`;
      case 'jira_link': return `Link ${a.key}: ${linkPhrase(a.type)} ${a.target}`;
      case 'gh_pr_comment': return `Comment on ${ghName(a)}`;
      case 'gh_pr_ready': return `Mark ${ghName(a)} ready for review`;
      case 'gh_pr_reviewers': return reviewersTitle(a);
      case 'gh_pr_edit': return `Edit ${ghName(a)}: ${prChanges(a).join(', ')}`;
      case 'gh_run_rerun': return `Rerun the failed jobs of run ${a.run} in ${a.repo}`;
      case 'gh_pr_review': {
        const pr = whose(a, ctx) + ghName(a);
        return a.event === 'approve' ? `Approve ${pr}` : a.event === 'request_changes' ? `Request changes on ${pr}` : `Review ${pr} with a comment`;
      }
    }
    return str(a.action);
  }

  // prLine says what the page read of a write's pull request: its title, whether it is a draft or
  // ended, and its author, you for your own; a repository or a pull request GitHub shows you none of
  // in those words, rather than GitHub's.
  function prLine(p) {
    if (!p) return undefined;
    if (p.pending) return 'Reading it on GitHub…';
    if (p.error) {
      return /Could not resolve to a Repository/i.test(p.error) ? 'GitHub shows you no such repository'
        : /Could not resolve to a PullRequest/i.test(p.error) ? 'GitHub shows you no such pull request' : `Not read: ${p.error}`;
    }
    const state = p.draft ? 'draft' : p.state === 'MERGED' ? 'merged' : p.state === 'CLOSED' ? 'closed' : '';
    return [p.title, state, p.viewerDidAuthor ? 'by you' : p.author && `by ${p.author}`].filter(Boolean).join(' · ') || undefined;
  }

  // cardRefusal says why a write's card offers no Apply, its fields right as they are, from what the
  // page read of what it writes to (ctx.targetOf): a repository Workbench does not write to from the
  // card's chat, a workspace's writing to its own repos alone, in ghwrite.go's words; an approval of
  // your own pull request, or a request for changes on it, which GitHub refuses; a pull request ready
  // for review already, or merged or closed, to mark ready. '' for none, or nothing read yet.
  function cardRefusal(a, ctx = {}) {
    const t = a ? targetInfo(a, ctx) : undefined;
    if (!t || t.pending || t.error) return '';
    if (t.known === false && inWorkspace(ctx)) {
      return `From a workspace's Agent tab, Workbench only writes to that workspace's repos: those of the pull requests its ticket's ledger entry records and of the clones it works in; ${a.repo} is neither`;
    }
    if (t.known === false) return `Workbench only writes to the repos of the pull requests it tracks and of the clones it works in; ${a.repo} is neither`;
    const p = t.pr;
    if (!p || p.error) return '';
    if (a.action === 'gh_pr_review' && p.viewerDidAuthor && a.event === 'approve') return 'GitHub does not let you approve your own pull request';
    if (a.action === 'gh_pr_review' && p.viewerDidAuthor && a.event === 'request_changes') return 'GitHub does not let you request changes on your own pull request';
    if (a.action === 'gh_pr_ready' && (p.state === 'MERGED' || p.state === 'CLOSED')) return `${ghName(a)} is ${p.state.toLowerCase()}: there is nothing to mark ready`;
    if (a.action === 'gh_pr_ready' && p.state === 'OPEN' && !p.draft) return `${ghName(a)} is ready for review already`;
    return '';
  }

  const REVIEW_DOES = {
    approve: 'Approves it, as you, on GitHub',
    request_changes: 'Requests changes, as you, on GitHub',
    comment: 'Comments, as you, on GitHub: it neither approves nor requests changes',
  };

  // actionDetails are the rows a card lists under its title: [label, value, tip?], value text or,
  // for the acceptance criteria and a create's custom fields, a list, of texts or {text, tip}; tip the
  // value's hover. The Jira rows show while Jira is on, in the statuses and lanes the profile names.
  // Beside Today, Jira stays as it is, which a ticket session started there and a Jira ticket moved to
  // the review lane there say, and a Jira ticket moved to the merged lane there says that the next
  // refresh moves its issue to the merged status; elsewhere one the agent starts moves an issue of the
  // to-do lane still to do in Jira to the start status (ctx.jiraMove), which it says, as a Jira ticket
  // moved to the merged lane, or to the review lane, says it moves its issue to their status first
  // (wbprofile.jiraGoal); Ready for review says that the ticket, and with the review follow on its
  // issue, follow. The ticket tool's commands are named as its name. A nudge's text shows whole. A
  // task space's check-off names its task as ctx.taskName(id) does, else by its id. A session's review
  // effort shows by its name, what the profile says it runs in its tip. A write lists what its title
  // leaves out: a summary cut short; the person, the team and the custom fields it sets by their names
  // once the page read them (ctx.namesOf), their IDs in the tips; a pull request's new title; what a
  // review does; and the pull request as the page read it (ctx.targetOf); its Markdown is its
  // preview's (actionPreview).
  function actionDetails(a, ctx = {}) {
    const rows = [];
    const add = (name, value, tip) => {
      if (value !== undefined && value !== '' && !(Array.isArray(value) && !value.length)) rows.push(tip ? [name, value, tip] : [name, value]);
    };
    switch (a.action) {
      case 'start_ticket': {
        const j = P.get().jira || {};
        add('Runs', `${P.opLabel('ticket', a.key)} in a new tmux session, ${a.key}-<n>`);
        if (!P.feature('jira')) break;
        if (inToday(ctx)) add('Jira', 'stays as it is');
        else if (ctx.jiraMove) add('Jira', `also moves ${a.key}${j.reopenStatus ? ` from ${j.reopenStatus}` : ''} to ${j.startStatus}`);
        break;
      }
      case 'add_task':
        add('Ticket', a.ticket);
        add('PR', a.pr && prName(a.pr));
        add('Does', 'Nothing changes in the ledger or Jira');
        break;
      case 'task_done':
        add('Task', (typeof ctx.taskName === 'function' && str(ctx.taskName(a.id))) || a.id);
        add('Does', 'Nothing changes in the ledger or Jira');
        break;
      case 'open_pr':
        add('Opens', a.url);
        break;
      case 'nudge_session':
        add('Sends', a.text);
        add('How', 'Typed into its claude with Enter, which runs it once its turn ends; its conversation resumed on it when no claude runs it');
        break;
      case 'show_on_board':
        add('Shows', a.key ? 'Its card, clearing a filter that would hide it' : 'Only the cards with those sessions; Esc shows them all again');
        break;
      case 'start_no_ticket':
        add('Session', a.start === false ? `none yet: it waits in ${P.laneName(TODO)}` : `${P.opLabel('ticket')} on its new nt- key`);
        break;
      case 'set_status': {
        const tool = P.get().tool, goal = P.jiraGoal(a.status);
        if (a.status === TODO) add('Opens', `Back to ${P.laneName(TODO)}` + (tool ? ', which shows what goes before anything does' : ''));
        else if (tool) add('Runs', `${tool} set ${a.key} status ${a.status}`);
        if (!goal || !KEY.test(a.key)) break;
        if (!inToday(ctx)) add('Jira', `first moves ${a.key} to ${goal}; if Jira cannot, you are asked before the card moves`);
        else add('Jira', a.status === 'merged' ? `the next refresh moves ${a.key} to ${goal}` : 'stays as it is');
        break;
      }
      case 'refresh':
        add('Does', refreshDoes());
        break;
      case 'clean_up': {
        const tool = P.get().tool;
        add('Opens', 'The Clean up dialog' + (tool ? ', which shows what goes before anything does' : ''));
        break;
      }
      case 'archive':
        if (P.get().tool) add('Runs', `${P.get().tool} archive ${a.key}`);
        break;
      case 'prefill_new_session':
        add('Opens', 'The New ticket workspace dialog, filled in, for you to finish');
        break;
      case 'open_file':
        add('Opens', a.line ? `The file in the editor, at line ${a.line}` : 'The file in the editor');
        break;
      case 'open_review':
        add('Opens', 'Its review tab: the diff against the base, change by change');
        break;
      case 'jira_create': {
        const names = namesInfo(a, ctx);
        if ([...a.summary].length > SUMMARY_SHOWN) add('Summary', a.summary);
        add('Parent', a.parent);
        if (a.assignee) add('Assignee', ...assigneeWords(a.assignee, names, true));
        add('Priority', a.priority);
        add('Labels', a.labels && a.labels.join(', '));
        if (a.team) add('Team', ...teamWords(a.team, names, ctx));
        if (a.fields && names && names.pending) add('Fields', 'Naming them in Jira…');
        else add('Fields', a.fields && Object.entries(a.fields).map(([id, v]) => fieldWords(id, v, names)));
        break;
      }
      case 'jira_update': {
        const names = namesInfo(a, ctx);
        add('Summary', a.summary);
        if (a.assignee && !['me', 'none'].includes(a.assignee)) add('Assignee', ...assigneeWords(a.assignee, names, false));
        if (a.team && a.team !== 'none') add('Team', ...teamWords(a.team, names, ctx));
        break;
      }
      case 'gh_pr_ready':
        if (P.feature('ticketTool')) add('Then', `Its ticket, if any, moves to ${P.laneName('in-review')} once none of its PRs is a draft${P.feature('jiraReview') ? ', and its issue too in Jira' : ''}`);
        break;
      case 'gh_pr_edit':
        add('New title', a.title);
        break;
      case 'gh_run_rerun':
        add('Run', runURL(a));
        break;
      case 'gh_pr_review':
        add('Review', REVIEW_DOES[a.event]);
        break;
    }
    if (a.action.startsWith('gh_pr_')) add('PR', prLine(prInfo(a, ctx)));
    add('Lane', a.lane && label(a.lane));
    add('Model', a.model);
    add('Effort', a.effort);
    add('Planner', a.planner && du.plannerValue(a.planner, a.planner_effort));
    add('Plan', a.plan, a.plan && P.text('ui.plan_' + a.plan));
    add('Review', a.review, a.review && P.text('ui.review_' + a.review));
    add('Criteria', list(a.acs).map((c, i) => `${du.criterionId(i)} ${c}`));
    add('Guidance', a.guidance && clip(oneLine(a.guidance), DETAIL_MAX));
    add('Instructions', a.extra && clip(oneLine(a.extra), DETAIL_MAX));
    return rows;
  }

  // refreshDoes says what a refresh does, as the profile has it: what it pulls (the to-do lane and the
  // Jira statuses while Jira is on, the PRs and their CI while GitHub is), then, with Jira, the moves
  // to the workflow's merged and review statuses and the close-out of the tickets done there.
  function refreshDoes() {
    const jira = P.feature('jira'), github = P.feature('github'), merged = P.jiraGoal('merged'), review = P.jiraGoal('in-review');
    if (!P.get().tool) return jira ? `Pulls ${P.laneName(TODO)}` : 'Reads the board again'; // a refresh without a ticket tool fetches the to-do lane alone
    const pulls = [jira && P.laneName(TODO), github && 'PRs', github && 'CI', jira && 'Jira status'].filter(Boolean);
    const moves = merged && review ? `moves the issues of the merged tickets on to ${merged} in Jira, and those of the tickets it moves into review on to ${review}, and `
      : merged ? `moves the issues of the merged tickets on to ${merged} in Jira, and ` : review ? `moves the issues of the tickets it moves into review on to ${review} in Jira, and ` : '';
    if (!pulls.length) return 'Reads the board again';
    return `Pulls ${andList(pulls)}` + (jira ? `, then ${moves}closes out those Done in Jira` : '');
  }

  // applyLabel is the label of a card's Apply button.
  function applyLabel(a) {
    return {
      start_ticket: 'Start session', start_no_ticket: a.start === false ? `Add to ${P.laneName(TODO)}` : 'Create & Start', set_status: a.status === TODO ? `Back to ${P.laneName(TODO)}…` : 'Move', refresh: 'Refresh',
      clean_up: 'Clean up…', archive: 'Archive', open_ticket: 'Show details', attach: 'Attach', prefill_new_session: 'Open Dialog…',
      open_file: 'Open', open_review: 'Review', add_task: 'Add', task_done: 'Check Off', open_pr: 'Open', nudge_session: 'Send', show_on_board: 'Show',
      jira_create: 'Create Issue', jira_update: 'Update Issue', jira_transition: 'Move in Jira', jira_comment: 'Add Comment', jira_link: 'Link Issues',
      gh_pr_comment: 'Add Comment', gh_pr_ready: 'Mark Ready', gh_pr_reviewers: a.remove ? 'Update Reviewers' : 'Request Review', gh_pr_edit: 'Edit PR',
      gh_run_rerun: 'Rerun Failed Jobs', gh_pr_review: { approve: 'Approve', request_changes: 'Request Changes', comment: 'Submit Review' }[a.event],
    }[a.action] || 'Apply';
  }

  // isView says whether an action only opens or shows something (VIEWS), as a move to todo opens
  // Back to the to-do lane.
  const isView = a => !!a && (VIEWS.includes(a.action) || (a.action === 'set_status' && a.status === TODO));

  // isWrite says whether an action writes to Jira or GitHub, through one of Workbench's routes;
  // writeTarget names which, '' for neither.
  const isWrite = a => !!a && Object.hasOwn(WRITE_ROUTES, a.action);
  const writeTarget = a => (!isWrite(a) ? '' : a.action.startsWith('jira_') ? 'Jira' : 'GitHub');

  // canApply says whether a card in state offers its action: one not applied yet; once done, one
  // that only opens something, again; once failed, one that writes to neither Jira nor GitHub, whose
  // retry might post twice what went through before it failed. A card being applied ('busy'),
  // refused, or whose write got no answer ('unknown') offers none.
  function canApply(state, a) {
    if (state === 'ready') return true;
    if (state === 'done') return isView(a);
    return state === 'failed' && !isWrite(a);
  }

  // PREVIEWS name the Markdown each write posts: its field, and what the preview calls it.
  const PREVIEWS = {
    jira_create: ['description', 'Description'], jira_update: ['description', 'New description'], jira_transition: ['comment', 'Comment'],
    jira_comment: ['body', 'Comment'], gh_pr_comment: ['body', 'Comment'], gh_pr_edit: ['body', 'New description'], gh_pr_review: ['body', 'Review comment'],
  };

  // actionPreview is the Markdown a write posts, for its card to render before it is applied: {label,
  // text}, which the card folds where it is taller than the fold (agent.js); null for none.
  function actionPreview(a) {
    const p = a && Object.hasOwn(PREVIEWS, a.action) ? PREVIEWS[a.action] : null;
    const text = p ? str(a[p[0]]) : '';
    return text ? { label: p[1], text } : null;
  }

  // writeRequest is what applying a write asks: its route, naming the card it applies, POST
  // /api/<path>?conv=<conversation>&ref=<proposal>, and its body, the action's own fields; null for an
  // action that writes nothing. The route records how it went as the card's outcome itself.
  function writeRequest(a, conv, ref) {
    if (!isWrite(a)) return null;
    const { action, ...body } = a;
    return { path: `${WRITE_ROUTES[action]}?${new URLSearchParams({ conv, ref })}`, body };
  }

  // NO_ANSWER is what a card says of a write whose route gave no answer, its request cut off or
  // Workbench out of reach: the write may still be on its way, and its outcome shows once the
  // conversation is read again.
  const NO_ANSWER = 'Workbench gave no answer, so it may still be applying it: reload to see how it went';

  // refusedOutcome is what the agent is told of a proposal the page refused (a 'refused' segment of
  // answer id): its proposal as it wrote it, an object cut as an outcome takes it (compactAction),
  // else its text cut, and why.
  function refusedOutcome(id, seg) {
    const action = plain(seg.parsed) ? compactAction(seg.parsed) : bytes(seg.raw) > OUTCOME_ACTION_MAX ? cutBytes(seg.raw, OUTCOME_ACTION_MAX) + '…' : seg.raw;
    return { ref: refOf(id, seg.index), action, ok: false, refused: true, result: seg.error };
  }

  // compactAction is the action an outcome tells the agent of, within what agent.go takes
  // (OUTCOME_ACTION_MAX bytes of JSON): as it is, else with its long texts cut, else only what names
  // it, its texts cut short and its lists and objects left out.
  function compactAction(a, max = OUTCOME_ACTION_MAX) {
    const size = x => bytes(JSON.stringify(x));
    if (size(a) <= max) return a;
    const out = { ...a };
    for (const f of LONG_TEXTS) if (typeof out[f] === 'string' && bytes(out[f]) > EXCERPT_MAX) out[f] = cutBytes(out[f], EXCERPT_MAX) + '…';
    if (size(out) <= max) return out;
    const short = v => (typeof v === 'string' && bytes(v) > NAME_KEEP ? cutBytes(v, NAME_KEEP) + '…' : v);
    return Object.fromEntries(Object.entries(out).filter(([, v]) => v === null || typeof v !== 'object').map(([k, v]) => [k, short(v)]));
  }

  // linkSpans splits what a card says at what it links: [{text}, {key}, {pr, text}, {url}, …], the
  // ticket keys of keys (their details), pull requests named OWNER/REPO#N (on GitHub) and web
  // addresses, adjacent text joined.
  function linkSpans(t, keys = new Set()) {
    const s = str(t), out = [];
    let at = 0;
    const text = x => {
      if (!x) return;
      const last = out[out.length - 1];
      if (last && Object.keys(last).length === 1 && 'text' in last) last.text += x; else out.push({ text: x });
    };
    for (const m of s.matchAll(LINKS)) {
      const span = m[1] ? { url: m[1] } : m[2] ? { pr: `https://github.com/${m[2]}/pull/${m[3]}`, text: m[0] } : keys.has(m[4]) ? { key: m[4] } : null;
      if (!span) continue;
      text(s.slice(at, m.index));
      out.push(span);
      at = m.index + m[0].length;
    }
    text(s.slice(at));
    return out.length ? out : [{ text: '' }];
  }

  // outcomeParts splits what became of a proposal from the address that ends it, which its card
  // links apart: {text, url}, url '' for none.
  function outcomeParts(t) {
    const s = str(t), m = /^([\s\S]*?):? (https?:\/\/\S+)$/.exec(s);
    return m && m[1] ? { text: m[1], url: m[2] } : { text: s, url: '' };
  }

  // createdKey is the key of the issue a create's outcome made, '' for none.
  const createdKey = t => { const m = /^Created ([A-Z][A-Z0-9]+-[0-9]+)(?![A-Za-z0-9-])/.exec(str(t)); return m ? m[1] : ''; };

  // actionKeys are the ticket keys an action names, which its card links to their details.
  const actionKeys = a => [a.key, a.target, a.parent].filter(k => typeof k === 'string' && (KEY.test(k) || du.isNoTicketKey(k)));

  // costLine words what an answer cost and how long it took, as agent.go keeps them on it (costUSD,
  // durationMs): "$0.14 · took 31s", "took 2m" without a cost (Codex reports none); '' for neither.
  function costLine(m) {
    const usd = Number(m && m.costUSD), ms = Number(m && m.durationMs);
    const cost = !(usd > 0) ? '' : usd < 0.005 ? '<$0.01' : '$' + usd.toFixed(2);
    // the panes' one length of time (paneutil.took): one unit, "took 31s", "took 2m"
    const s = ms > 0 ? Math.round(ms / 1000) : 0;
    const took = !(ms > 0) ? '' : 'took ' + (!s ? '<1s' : s < 60 ? `${s}s` : s < 3600 ? `${Math.round(s / 60)}m` : `${Math.round(s / 3600)}h`);
    return [cost, took].filter(Boolean).join(' · ');
  }

  // ---- what became of the proposals

  const refOf = (messageID, index) => `${messageID}.${index}`;

  // outcomes maps the refs of a conversation's proposals to what last became of each: its applied
  // message, a write being applied among them (applying), as the server records it while it runs,
  // and a proposal the page refused (refused); or an outcome the server did not take yet (unsent:
  // {ref, ok, result, dismissed, refused}).
  function outcomes(messages, unsent = []) {
    const out = new Map();
    for (const m of list(messages)) {
      if (m && m.role === 'applied' && m.ref) {
        out.set(m.ref, { ok: m.ok === true, text: str(m.text), dismissed: m.dismissed === true, applying: m.applying === true, refused: m.refused === true });
      }
    }
    for (const o of list(unsent)) {
      if (o && o.ref) out.set(o.ref, { ok: o.ok === true && !o.dismissed, text: str(o.result), dismissed: o.dismissed === true, applying: false, refused: o.refused === true });
    }
    return out;
  }

  // cardState is what a card shows: 'busy' while it applies, here or, for a write, wherever its
  // route runs it; 'ready' before anything became of it; then 'dismissed', 'refused' (told the
  // agent, not dismissed yet), 'done' or 'failed'.
  function cardState(outcome, busy) {
    if (busy || (outcome && outcome.applying)) return 'busy';
    if (!outcome) return 'ready';
    if (outcome.dismissed) return 'dismissed';
    if (outcome.refused) return 'refused';
    return outcome.ok ? 'done' : 'failed';
  }

  // lastTurn says how a conversation's last turn ended: 'running'; 'stopped' or 'failed' when its
  // answer has an error; 'lost' for a question left without an answer while no turn runs (Workbench
  // restarted during it); '' when it was answered, or for no turn at all.
  function lastTurn(conv) {
    if (!conv) return '';
    if (conv.running) return 'running';
    const msgs = list(conv.messages);
    for (let i = msgs.length - 1; i >= 0; i--) {
      const m = msgs[i];
      if (!m || m.role === 'applied') continue;
      if (m.role === 'user') return 'lost';
      return !m.error ? '' : m.error === 'stopped' ? 'stopped' : 'failed';
    }
    return '';
  }

  // asked reports whether a question was asked in a conversation, which fixes its agent.
  const asked = conv => list(conv && conv.messages).some(m => m && m.role === 'user');

  // walkable reports whether an answer (m) of a chat (conv) offers a walkthrough of the code it is
  // about: an answer of a question's chat that came whole.
  const walkable = (conv, m) => !!conv && conv.kind === QUESTION && !!m && m.role === 'assistant' && !m.error && !!str(m.text).trim();

  // ---- titles and keys

  // titleFromText makes a title of a question, as the server does: its first line, white space
  // single spaces, cut after a word.
  function titleFromText(t) {
    const line = oneLine(str(t).trim().split('\n')[0]);
    const chars = [...line];
    if (chars.length <= TITLE_MAX) return line;
    let cut = chars.slice(0, TITLE_MAX - 1).join('');
    const sp = cut.lastIndexOf(' ');
    if (sp > cut.length / 2) cut = cut.slice(0, sp);
    return cut.replace(/[ ,.;:]+$/, '') + '…';
  }

  // titleOf is a conversation's title: its own, else its first question's, else 'New chat'.
  function titleOf(conv) {
    if (!conv) return 'New chat';
    if (conv.title) return conv.title;
    const q = list(conv.messages).find(m => m && m.role === 'user');
    return (q && titleFromText(q.text)) || 'New chat';
  }

  // answerTopic names what an answer (its id) of a chat is about, for a walkthrough of its code: the
  // question it answers, as a title, as the server names it; else the chat's title.
  function answerTopic(conv, id) {
    const msgs = list(conv && conv.messages), at = msgs.findIndex(m => m && m.id === id);
    const q = at > 0 ? msgs.slice(0, at).reverse().find(m => m && m.role === 'user') : null;
    return (q && titleFromText(q.text)) || titleOf(conv);
  }

  // knownKeys are the ticket keys the board knows: its tickets, the issues of its to-do lane and the
  // Jira work it does not track.
  function knownKeys(data) {
    const keys = new Set();
    for (const t of list(data && data.tickets)) if (t && t.key) keys.add(t.key);
    for (const i of list(data && data.todo && data.todo.issues)) if (i && i.key) keys.add(i.key);
    for (const i of list(data && data.untracked && data.untracked.issues)) if (i && i.key) keys.add(i.key);
    return keys;
  }

  // keySpans splits text at the ticket keys of known: [{text}, {key}, …], adjacent text joined.
  function keySpans(t, known) {
    const s = str(t), out = [];
    let at = 0;
    for (const m of s.matchAll(TICKET_KEYS)) {
      const start = m.index + m[1].length;
      if (!known.has(m[2])) continue;
      if (start > at) out.push({ text: s.slice(at, start) });
      out.push({ key: m[2] });
      at = start + m[2].length;
    }
    if (at < s.length || !out.length) out.push({ text: s.slice(at) });
    return out;
  }

  // workspaceKey is the ticket of the workspace at root on the board (data), as agent.go's
  // agentWorkspaceTicket finds it: the one whose space it is, else the one it is named after; before
  // the board loaded, the key the workspace is named after. A group of a ticket's stack
  // (<spaces>/<KEY>-stack/<group>) is its ticket's space's. '' for none.
  function workspaceKey(data, root) {
    const st = ST ? ST.parseStackPath(str(root)) : null;
    const r = st && st.group && !st.rest ? st.parent : str(root).replace(/\/+$/, ''), base = baseName(r);
    if (!r) return '';
    if (!data) return du.isNoTicketKey(base) || KEY.test(base) ? base : '';
    const ts = list(data.tickets).filter(Boolean);
    const t = ts.find(x => x.space && x.space.path === r) || ts.find(x => x.key === base);
    return t ? t.key : '';
  }

  // toolLog turns an answer's tool calls into the progress lines wtutil words.
  const toolLog = tools => list(tools).filter(Boolean).map(t => ({ kind: 'tool', name: str(t.name), detail: str(t.detail), path: str(t.path), glob: str(t.glob) }));

  // ---- what a workspace's editor shows

  // cutBytes is s cut to at most n bytes of UTF-8 on a character boundary.
  function cutBytes(s, n) {
    const enc = new TextEncoder();
    if (enc.encode(s).length <= n) return s;
    let used = 0, out = '';
    for (const ch of s) {
      used += enc.encode(ch).length;
      if (used > n) break;
      out += ch;
    }
    return out;
  }

  // editorContext is what a workspace's editor shows, as POST /api/agent/ask takes it: the file open
  // (info as CB.actions.selectionInfo answers it: path, the selected lines a and b, empty, the
  // selected text), from the workspace's root (absolute outside it), the lines selected and their
  // text, cut at SELECTION_MAX bytes, and the base the Changes view compares with; null without a
  // file.
  function editorContext(info, root, base = '') {
    const p = info && typeof info.path === 'string' ? info.path : '';
    if (!p.startsWith('/')) return null;
    const r = str(root).replace(/\/+$/, '');
    const out = { file: r && p.startsWith(r + '/') ? p.slice(r.length + 1) : p };
    if (!info.empty && info.a > 0 && info.b >= info.a && str(info.selected).trim()) {
      Object.assign(out, { from: info.a, to: info.b, text: cutBytes(str(info.selected), SELECTION_MAX) });
    }
    if (base) out.base = base;
    return out;
  }

  // composerWith is what the composer reads once Ask the agent fills it with fill, given what it
  // holds (typed): fill when it is empty; else what was typed, kept, with fill after it on a new
  // paragraph when fill is a question of its own (own), or as it was when fill is only the default
  // ask, which the attached change says already.
  function composerWith(typed, fill, own) {
    const kept = String(typed || '').replace(/\s+$/, '');
    if (!kept.trim()) return fill;
    return own ? `${kept}\n\n${fill}` : kept;
  }

  // changeContext is a change of a review tab as a question to the workspace at root takes it
  // (CB.agent.askAbout's {file, from, to, side, diff}, file absolute or from the root): the file from
  // the root, the lines on their side ('old' for the base version's), and the diff, at most DIFF_MAX
  // bytes of it; null without a file of the workspace.
  function changeContext(o, root) {
    const file = workspacePath(o && o.file, root);
    if (!file) return null;
    const out = { file }, from = lineNo(o.from), to = lineNo(o.to) || from;
    if (from && to >= from) Object.assign(out, { from, to });
    if (o.side === 'old' && out.from) out.side = 'old';
    const diff = str(o.diff).replace(/\s+$/, '');
    if (diff.trim()) out.diff = cutBytes(diff, DIFF_MAX);
    return out;
  }

  // contextLabel says in a line what a question will take of the editor: "server/x.go", "server/x.go
  // · lines 4–9", a change "server/x.go · old lines 4–9 · change", or '' for nothing.
  function contextLabel(ctx) {
    if (!ctx || !ctx.file) return '';
    const change = ctx.diff ? ' · change' : '';
    if (!ctx.from) return ctx.file + change;
    const lines = ctx.to > ctx.from ? `lines ${ctx.from}–${ctx.to}` : `line ${ctx.from}`;
    return `${ctx.file} · ${ctx.side === 'old' ? 'old ' : ''}${lines}${change}`;
  }

  // ---- what the page keeps of its chats across reloads

  // newKey names a scope's new chat among the views.
  const newKey = scope => 'new:' + scope;

  // cleanViews reads agent.views: by chat id, or newKey(scope) for a scope's new chat, {at, draft?,
  // scroll?, agent?, model?, effort?, readOnly?}: the unsent draft, the messages' scroll from the top
  // (none when they were at the end, which follows what comes), and a new chat's agent, model, effort
  // and whether it only reads.
  function cleanViews(stored) {
    const out = {};
    if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return out;
    for (const [k, v] of Object.entries(stored)) {
      if (!v || typeof v !== 'object') continue;
      const e = { at: Number.isFinite(v.at) ? v.at : 0 };
      if (typeof v.draft === 'string' && v.draft) e.draft = v.draft;
      if (Number.isFinite(v.scroll) && v.scroll >= 0) e.scroll = v.scroll;
      if (AGENTS.includes(v.agent)) e.agent = v.agent;
      if (modelOf(v.model)) e.model = modelOf(v.model);
      if (typeof v.effort === 'string' && v.effort) e.effort = v.effort;
      if (v.readOnly === true) e.readOnly = true;
      if (Object.keys(e).length > 1) out[k] = e;
    }
    return prune(out);
  }

  // prune keeps the VIEWS_MAX views written last.
  function prune(views) {
    const keys = Object.keys(views);
    if (keys.length <= VIEWS_MAX) return views;
    const keep = new Set(keys.sort((a, b) => views[b].at - views[a].at).slice(0, VIEWS_MAX));
    return Object.fromEntries(Object.entries(views).filter(([k]) => keep.has(k)));
  }

  // keepView is views with the view of key changed by patch ({draft?, scroll?, agent?, model?,
  // effort?}; '' or null drops a field), written at; a view left empty goes, and beyond VIEWS_MAX
  // the ones written longest ago.
  function keepView(views, k, patch, at = Date.now()) {
    const e = { ...(views[k] || {}) };
    for (const [f, v] of Object.entries(patch)) {
      if (v == null || v === '') delete e[f]; else e[f] = v;
    }
    const out = { ...views };
    delete out[k];
    delete e.at;
    if (Object.keys(e).length) out[k] = { ...e, at };
    return prune(out);
  }

  // forgetViews is views without the views of ids, chats deleted.
  function forgetViews(views, ids) {
    const out = { ...views };
    for (const id of ids) delete out[id];
    return out;
  }

  // openOf reads agent.open: the chat shown last in each scope, {scope: id}. A string kept before
  // scopes is the board's.
  function openOf(stored) {
    if (typeof stored === 'string') return stored ? { board: stored } : {};
    const out = {};
    if (stored && typeof stored === 'object' && !Array.isArray(stored)) for (const [k, v] of Object.entries(stored)) if (typeof v === 'string' && v) out[k] = v;
    return out;
  }

  // questionProblem says why the server would refuse a question, before it goes (and its chat is
  // made), so the text stays in the composer to shorten; '' when it takes it.
  // ---- a message typed while the agent answers (D-01): it waits and goes when the answer ends

  // queueAdd puts text (and images) on a chat's queue: a second message joins the first under a
  // blank line. queueNext says what the queue does as the chat stands: 'wait' while the answer runs
  // or a question is being sent, 'send' once it ended whole, 'hold' when it failed, was stopped or was
  // lost (the person decides: Send now or Cancel), '' with nothing queued.
  function queueAdd(queued, text, images) {
    const t = String(text || '').trim(), imgs = list(images);
    if (!t && !imgs.length) return queued || null;
    return queued ? { text: [queued.text, t].filter(Boolean).join('\n\n'), images: [...list(queued.images), ...imgs] } : { text: t, images: imgs };
  }
  function queueNext(conv) {
    if (!conv || !conv.queued) return '';
    if (conv.running || conv.asking) return 'wait';
    return lastTurn(conv) ? 'hold' : 'send';
  }

  // ---- how a turn that ended short reads (D-04, D-05)

  // turnError words an answer's error for the chat: {quiet, text, details}. Stopped is no failure: a
  // quiet line. A failure is one plain sentence for the cases known, with what the server said kept
  // for the Details fold; an error that is plain words already stays as it is, but for its first letter,
  // which a server's lower-case error ("claude ended without an answer") gets in capital (CX-02).
  const TURN_ERRORS = [
    [/overloaded|\b529\b/i, 'The model is overloaded. Try again in a moment.'],
    [/rate.?limit|\b429\b|too many requests/i, 'The rate limit was reached. Try again in a moment.'],
    [/\b401\b|unauthori[sz]ed|authentication|invalid api key|not logged in|login/i, 'The agent is not signed in. Sign in from a terminal, then try again.'],
    [/context|prompt is too long|too many tokens/i, 'The chat is too long for the model. Start a new chat.'],
    [/timed? ?out|deadline/i, 'The agent took too long to answer. Try again.'],
    [/ECONNREFUSED|ENOTFOUND|network|failed to fetch|socket hang up/i, 'The agent could not reach its service. Check the connection, then try again.'],
    [/\b5\d\d\b|internal server error|api_error/i, 'The agent\'s service failed. Try again in a moment.'],
  ];
  function turnError(error) {
    const raw = String(error || '').trim();
    if (!raw) return { quiet: false, text: '', details: '' };
    if (raw === 'stopped' || raw === 'Stopped.') return { quiet: true, text: 'Stopped by you', details: '' };
    const known = TURN_ERRORS.find(([re]) => re.test(raw));
    const machine = /[{}\[\]]|"\w+":/.test(raw) || raw.length > 160;
    if (known) return { quiet: false, text: known[1], details: machine || raw !== known[1] ? raw : '' };
    return machine ? { quiet: false, text: 'The answer failed.', details: raw } : { quiet: false, text: raw.charAt(0).toUpperCase() + raw.slice(1), details: '' };
  }

  // chatState is what a chat is doing, for the pane's head ("Chat · answering"): answering while a
  // turn runs, asking you while it waits on an answer of yours, '' at rest.
  const chatState = c => (!c ? '' : c.asking ? 'asking you' : c.running ? 'answering' : '');

  // captureItems are the QA captures a chat can attach (D-11), from the ticket's listing (GET
  // /api/artifacts): its pictures, newest first, the first max of them, [{name, url}].
  function captureItems(listing, max = 24) {
    const all = Array.isArray(listing && listing.artifacts) ? listing.artifacts : [];
    return all.filter(a => a && a.kind === 'image' && a.name && a.url)
      .sort((a, b) => String(b.modified || '').localeCompare(String(a.modified || ''))).slice(0, max).map(a => ({ name: String(a.name), url: String(a.url) }));
  }

  // refPath is a reference's path without its lines: "api/export.go:12-14" → "api/export.go".
  const refPath = target => String(target || '').replace(/:\d+(-\d+)?$/, '');

  // fileTarget is a relative link of an answer as a file to open (D-06): "web/src/api.ts",
  // "./main.go#L12"; '' for a web address, an anchor, an absolute path or one that climbs out.
  function fileTarget(href) {
    let h = String(href || '').trim();
    try { h = decodeURIComponent(h); } catch { /* as written */ }
    if (!h || /^[a-z][a-z0-9+.-]*:/i.test(h) || h.startsWith('#') || h.startsWith('/') || h.startsWith('~')) return '';
    const m = /^(.*?)(?:#L(\d+)(?:-L?(\d+))?)?$/.exec(h.replace(/[?].*$/, '')), path = m[1].replace(/^\.\//, '');
    if (!path || path.split('/').includes('..') || /[\s<>"|]/.test(path) || path.endsWith('/')) return '';
    return m[2] ? `${path}:${m[2]}${m[3] ? '-' + m[3] : ''}` : `${path}:1`;
  }

  // imageTarget is an answer's image as a file of the workspace to show inline (D-06): a relative
  // path to a picture; '' for any other source.
  function imageTarget(src) {
    const t = fileTarget(String(src || '').split(/[?#]/)[0]).replace(/:1$/, '');
    return /\.(png|jpe?g|gif|webp|svg|avif)$/i.test(t) ? t : '';
  }
  // SHORT_PANE is the pane height under which the composer keeps only its field and Send (D-12).
  const SHORT_PANE = 340;

  function questionProblem(text) {
    const n = new TextEncoder().encode(String(text || '').trim()).length;
    return n > QUESTION_MAX ? `The question is ${(n / 1024).toFixed(1)} KB, and the agent takes at most ${QUESTION_MAX >> 10} KB: shorten it` : '';
  }

  return { queueAdd, queueNext, turnError, fileTarget, refPath, captureItems, chatState, imageTarget, SHORT_PANE,
    FIXED, QUESTION, START_LANES, AGENTS, SELECTION_MAX, TODAY_MAX, questionProblem, agentOf, agentLabel, effortsOf, effortOf, effortLabel, modelsOf, modelOf, modelName, modelLabel,
    modelChoices, inWorkspace, chips, sessionItems, emptyText, checkAction, workspacePath, parseAnswer, sentOutcome, actionAt, actionTitle, actionDetails, applyLabel, isView, costLine, prName,
    WRITES, isWrite, writeTarget, canApply, actionPreview, writeRequest, NO_ANSWER, compactAction, linkSpans, outcomeParts, createdKey, actionKeys, prOfAction,
    cardRefusal, namesQuery, refusedTitle, refusedOutcome,
    refOf, outcomes, cardState, lastTurn, asked, walkable, titleFromText, titleOf, answerTopic, knownKeys, keySpans, workspaceKey, toolLog, cutBytes, editorContext,
    changeContext, composerWith,
    contextLabel, newKey, cleanViews, keepView, forgetViews, openOf,
  };
})();

if (typeof module !== 'undefined') module.exports = agentutil;
