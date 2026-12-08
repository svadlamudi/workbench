'use strict';
// profile.js: the user's profile as GET /api/profile answers it (profile.go), the global wbprofile:
// which features are on (feature), the folders, the dev env, the Jira workflow and its lanes and stage
// chips, the operations' labels and the previews of what is typed, the PR announcement, the examples,
// and the texts the user replaced (text). fill is the template engine of the settings, as texts.go
// fills them. boot loads the profile once (load), retrying, before anything reads it, and shows an
// error in the app's place when it cannot; scripts read it at call time (get), never as they load.
// Tests set a fixture (set) and take it back (reset): get answers the generic defaults only where
// nothing was loaded. No DOM, so the node tests load it.

const wbprofile = (() => {
  const ROUTE = '/api/profile';
  const RETRY_WAITS = [1000, 2000, 4000]; // between the four tries of load

  // DEFAULTS are the generic defaults: no profile, nothing on. The previews are the server's to word.
  const DEFAULTS = freeze({
    features: { jira: false, github: false, ticketTool: false, devEnv: false, jiraMerge: false, jiraReview: false, stagedLane: false, jiraTeam: false,
      epicLink: false, jiraRest: false, clones: false, autoWalkthrough: false, slack: false },
    shell: 'sh',
    tool: '',
    dirs: { tickets: '~/.local/share/workbench/tickets', spaces: '~/.local/share/workbench/spaces', clones: '', docs: '~/.local/share/workbench/docs',
      docsName: 'docs', docsLabel: '~/.local/share/workbench/docs', artifacts: ['/tmp'] },
    spaceDocsFolder: 'ticket-docs',
    devEnv: null,
    jira: { startStatus: 'In Progress', reopenStatus: 'To Do', reviewStatus: '', mergedStatus: '', stagedStatus: '', path: [], pastMerged: [], teamField: '' },
    lanes: { todo: 'To Do', 'in-review': 'In review', merged: 'Merged' },
    stages: [],
    granularRepos: [],
    operations: {
      ticket: { mode: 'builtin', skills: [], label: 'the built-in ticket prompt' },
      approve: { mode: 'builtin', skills: [], label: 'the built-in approval prompt' },
      reviewRound: { mode: 'builtin', skills: [], label: 'the built-in review round prompt' },
      prFeedback: { mode: 'builtin', skills: [], label: 'the built-in PR feedback prompt' },
      pullMain: { mode: 'builtin', skills: [], label: 'the built-in pull prompt' },
      reviewPrs: { mode: 'builtin', skills: [], label: 'the built-in reviewer prompt' },
      board: { mode: 'builtin', skills: [], label: '' },
    },
    previews: { ticketStart: '', ticketStartNoTicket: '', ticketStartReview: '', ticketStartNoTicketReview: '', ticketStartOptions: '', ticketStartNoTicketOptions: '',
      submit: '', pullMain: '' },
    prAnnounce: { label: 'Copy PR list', tip: 'Copy the PR links:', copied: '{links} of {key}', header: '{key}:[[ {title}]]', line: '{repo}: {url}', order: [], last: [], names: {} },
    examples: { issueKey: 'PROJ-123', project: 'PROJ' },
    texts: {
      'ui.status_starting': 'Not in the ledger yet: its session adds it once it runs',
      'ui.status_exited': 'Its session exited before it added the ticket to the ledger',
      'ui.approve_partial_note': 'The ticket stays in review until you approve Everything: its PRs stay drafts.',
      'ui.approve_finish_note': 'Nothing else is left to approve: pick Everything instead to finish the review, which marks the PRs ready for review.',
      'ui.review_auto': "The session picks the review from the change's risk",
      'ui.review_light': 'The lightest review, for trivial changes such as copy or a colour',
      'ui.review_medium': 'A moderate review',
      'ui.review_high': 'A thorough review',
      'ui.review_max': 'The most thorough review',
      'ui.plan_auto': "The session picks the planning depth from the change's risk",
      'ui.plan_light': 'A quick plan from one pass over the code',
      'ui.plan_medium': 'A plan with focused research',
      'ui.plan_high': 'Parallel research across the repos and a self-critique of the plan',
      'ui.plan_max': 'High, plus an independent audit of the plan before you see it',
    },
  });

  // The lanes of Workbench's own, and the ledger's statuses' labels where no lane names them.
  const LANE_NAMES = { sessions: 'Sessions', research: 'Research', implementing: 'Implementing', verifying: 'Verifying', 'awaiting-review': 'Awaiting review',
    done: 'Done', parked: 'Parked' };
  const STATUS_NAMES = { ...LANE_NAMES, 'pr-open': 'PR open' };

  let loaded = null;

  function freeze(o) {
    for (const v of Object.values(o)) if (v && typeof v === 'object') freeze(v);
    return Object.freeze(o);
  }

  // ---- the template engine: {name} placeholders, [[ … ]] kept when every placeholder inside has a value

  const PLACEHOLDER = /^\{([A-Za-z][A-Za-z0-9_]*)\}/;

  // parse splits a template into its parts, as texts.go's parseText does; null for one it refuses.
  function parse(tpl) {
    const parts = [];
    let seg = null, lit = '';
    const add = p => (seg || parts).push(p);
    const flush = () => { if (lit) { add({ text: lit }); lit = ''; } };
    for (let i = 0; i < tpl.length;) {
      if (tpl.startsWith('[[', i)) {
        if (seg) return null;
        flush();
        seg = [];
        i += 2;
      } else if (tpl.startsWith(']]', i)) {
        if (!seg) return null;
        flush();
        if (!seg.some(p => p.name)) return null;
        parts.push({ segment: seg });
        seg = null;
        i += 2;
      } else {
        const m = tpl[i] === '{' && PLACEHOLDER.exec(tpl.slice(i));
        if (m) {
          flush();
          add({ name: m[1] });
          i += m[0].length;
        } else {
          lit += tpl[i];
          i++;
        }
      }
    }
    if (seg) return null;
    flush();
    return parts;
  }

  // fill fills a template: each placeholder takes its value in vars, as it is and never read again,
  // one missing taking nothing; an optional segment stays when all its placeholders have a value;
  // the result is trimmed. A template parse refuses has its placeholders filled and its brackets kept.
  function fill(tpl, vars) {
    const v = vars || {}, s = tpl == null ? '' : String(tpl);
    const value = name => (v[name] == null ? '' : String(v[name]));
    const parts = parse(s);
    if (!parts) return s.replace(/\{([A-Za-z][A-Za-z0-9_]*)\}/g, (_, name) => value(name)).trim();
    const emit = ps => ps.map(p => {
      if (p.segment) return p.segment.some(q => q.name && !value(q.name)) ? '' : emit(p.segment);
      return p.name ? value(p.name) : p.text;
    }).join('');
    return emit(parts).trim();
  }

  // ---- loading

  // load reads GET /api/profile, trying again after 1, 2 and 4 s; it answers the profile, or fails
  // naming the route and the last answer. A 401 goes to the login page, as every request of the page
  // does, and fails at once (err.unauthorized).
  async function load({ fetch: get = globalThis.fetch, sleep = ms => new Promise(r => setTimeout(r, ms)), login = toLogin } = {}) {
    let why = '';
    for (let i = 0; i <= RETRY_WAITS.length; i++) {
      if (i > 0) await sleep(RETRY_WAITS[i - 1]);
      let res;
      try {
        res = await get(ROUTE, { cache: 'no-store' });
      } catch (err) {
        why = err.message;
        continue;
      }
      if (res.status === 401) {
        login();
        throw Object.assign(new Error('unauthorized'), { unauthorized: true });
      }
      if (res.ok) {
        try {
          loaded = await res.json();
          return loaded;
        } catch (err) {
          why = err.message;
          continue;
        }
      }
      let body = '';
      try { body = (await res.text()).trim(); } catch { /* the status says enough */ }
      why = `${res.status}${body ? ': ' + body : res.statusText ? ' ' + res.statusText : ''}`;
    }
    throw new Error(`GET ${ROUTE} answered ${why}`);
  }

  function toLogin() { location.href = '/login.html' + location.hash; }

  const get = () => loaded || DEFAULTS;
  const set = profile => { loaded = profile; };
  const reset = () => { loaded = null; };
  const isLoaded = () => loaded != null;

  // ---- reading it

  const feature = name => !!(get().features || {})[name];

  // text is text id as the user worded it, else its built-in, filled with vars.
  const text = (id, vars) => fill((get().texts || {})[id] ?? DEFAULTS.texts[id] ?? '', vars);

  // op is operation name as the page names it (ticket, approve, reviewRound, prFeedback, pullMain,
  // reviewPrs, board): {mode, skills, label}, with file for a prompt file and defersTo for a built-in round
  // that hands its protocol to the ticket operation's skill.
  const op = name => (get().operations || {})[name] || DEFAULTS.operations[name] || { mode: 'builtin', skills: [], label: '' };

  // opLabel names what an operation runs, for key when given: its skills run on the key ("/ticket
  // PROJ-1"), else its prompt ("the built-in ticket prompt for PROJ-1").
  function opLabel(name, key) {
    const o = op(name);
    if (o.mode === 'skill' && o.skills.length) return o.skills.map(s => (key ? `${s} ${key}` : s)).join(' and ');
    return key ? `${o.label} for ${key}` : o.label;
  }

  // preview is what the server types for an operation, its tokens filled with vars: {key},
  // {key_lower}, {session_id}, {review}, {plan}, {planner}, {options}, {choices}.
  const preview = (name, vars) => fill((get().previews || {})[name] || '', vars);

  // laneName is a lane's label: the workflow names the to-do, in-review, merged and staged lanes;
  // '' for a staged lane the workflow has none of.
  const laneName = id => (get().lanes || {})[id] ?? LANE_NAMES[id] ?? '';

  // statusLabel is a ledger status's label: its lane's, or its own for pr-open.
  function statusLabel(status) {
    if (status === 'todo' || status === 'in-review' || status === 'merged') return laneName(status);
    return STATUS_NAMES[status] || status;
  }

  // jiraGoal is the Jira status a ticket's move to a ledger status takes its issue to, while Jira is
  // on: merged's and in-review's; '' for a move that leaves Jira alone.
  function jiraGoal(status) {
    if (!feature('jira')) return '';
    const jira = get().jira || {};
    if (status === 'merged') return jira.mergedStatus || '';
    if (status === 'in-review') return jira.reviewStatus || '';
    return '';
  }

  // stages are the Board's stage chips: [{id, name, short, lanes}], none while Jira is off.
  const stages = () => get().stages || [];

  return { ROUTE, DEFAULTS, fill, load, get, set, reset, isLoaded, feature, text, op, opLabel, preview, laneName, statusLabel, jiraGoal, stages };
})();

if (typeof module !== 'undefined') module.exports = wbprofile;
