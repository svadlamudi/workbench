'use strict';
// taskworkutil.js: pure helpers of the Work on Task dialog (taskwork.js): the kind of work a task
// gets, the title and instructions the dialog starts with, the acceptance criteria a Code task's
// item takes from the instructions and the folder a task space gets (both as taskspace.go makes
// them), the repos to pick from the clones (under the profile's clones_dir), and the body of POST
// /api/taskspaces. No DOM or app.js state, so the node tests load it; the browser sees it as the
// global taskworkutil.

const taskworkutil = (() => {
  const P = typeof wbprofile !== 'undefined' ? wbprofile : require('./profile.js');
  // The kinds of work taskspace.go takes, as the dialog names them; a task the tidy agent guessed no
  // kind for is research.
  const KINDS = ['code', 'research', 'other'];
  const KIND_LABELS = { code: 'Code', research: 'Research', other: 'Other' };
  const CODE = 'code';
  const DEFAULT_KIND = 'research';
  const CLAUDE = 'claude', CODEX = 'codex';
  // What taskspace.go takes: a title of a no-ticket item's length, instructions of a question's
  // size in the Agent tab (UTF-8 bytes), the repos a Code task names, a folder name with its -N, and
  // the acceptance criteria a no-ticket item takes.
  const LIMITS = { title: 200, instructions: 8 << 10, repos: 20, name: 48, criteria: 30, criterion: 500 };
  const PREFIX = 'task-';      // a task space's folder, task-<slug>
  const SUFFIX_ROOM = 4;       // what a folder name keeps free for the -N that makes it unique, as "-999"
  const NOTE_EXCERPT = 200;    // characters of a note the instructions quote when the whole notes do not fit
  const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  // A code fence's line, and a list item, as taskspace.go reads the instructions.
  const FENCE = /^ {0,3}(`{3,}|~{3,})/;
  const BULLET = /^ {0,3}(?:[-*+•]|[0-9]{1,3}[.)])[ \t]+([^ \t].*)$/;
  // The repo of a pull request link, and a repo#N reference in a task's text.
  const PR_REPO = /^https:\/\/github\.com\/[A-Za-z0-9._-]+\/([A-Za-z0-9._-]+)\/pull\/[0-9]+/;
  const REPO_REF = /(?:^|[^\w/.#-])([A-Za-z0-9][A-Za-z0-9._-]*)#[0-9]+\b/g;

  const str = v => (v == null ? '' : String(v));
  const list = v => (Array.isArray(v) ? v : []);
  const oneLine = s => str(s).replace(/\s+/g, ' ').trim();
  const chars = s => [...str(s)];
  const bytes = s => new TextEncoder().encode(str(s)).length;
  const clip = (s, n) => { const c = chars(s); return c.length > n ? c.slice(0, n - 1).join('') + '…' : str(s); };
  // normalize is text as taskspace.go keeps the instructions: line ends made \n, the white space
  // around it dropped.
  const normalize = s => str(s).replace(/\r\n?/g, '\n').trim();

  // kinds are the kinds the dialog offers: Code only while a ticket tool keeps the ledger its no-ticket
  // item goes in.
  const kinds = () => KINDS.filter(k => k !== CODE || P.feature('ticketTool'));

  // kindOf is the kind the dialog starts on: the tidy agent's guess (guess, else the task's kind)
  // when it is one it offers, else research.
  const kindOf = (task, guess) => [guess, task && task.kind].find(k => kinds().includes(k)) || DEFAULT_KIND;

  // titleOf is the title the dialog starts with: the task's text on one line, cut after a word to fit.
  function titleOf(task) {
    const text = oneLine(task && task.text), c = chars(text);
    if (c.length <= LIMITS.title) return text;
    const cut = c.slice(0, LIMITS.title).join(''), i = cut.lastIndexOf(' ');
    return (i >= LIMITS.title / 2 ? cut.slice(0, i) : cut).trim();
  }

  // dueText words a task's deadline, YYYY-MM-DD or YYYY-MM-DDTHH:MM, as TASK.md says it (taskspace.go's
  // taskspaceDue): "Wednesday 2026-10-28", "Wednesday 2026-10-28 15:00"; another value as it is.
  function dueText(due) {
    const s = str(due), m = /^([0-9]{4})-([0-9]{2})-([0-9]{2})(?:T([0-9]{2}):([0-9]{2}))?$/.exec(s);
    if (!m) return s;
    const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
    if (d.getUTCMonth() !== +m[2] - 1 || d.getUTCDate() !== +m[3] || (m[4] && (+m[4] > 23 || +m[5] > 59))) return s;
    const day = `${WEEKDAYS[d.getUTCDay()]} ${m[1]}-${m[2]}-${m[3]}`;
    return m[4] ? `${day} ${m[4]}:${m[5]}` : day;
  }

  // resourceLines are a resource's lines in the instructions: a link with its title, a note quoted
  // whole (mode 'whole'), as an excerpt ('excerpt') or by its title alone ('title'), a file by name.
  function resourceLines(r, mode) {
    const title = oneLine(r && r.title);
    switch (r && r.kind) {
      case 'link': return [`Link: ${title ? title + ' ' : ''}<${str(r.url).trim()}>`];
      case 'note': {
        const text = normalize(r.text), head = `Note: ${title || 'untitled'}`;
        if (mode === 'title' || !text) return [head];
        const body = mode === 'excerpt' ? clip(oneLine(text), NOTE_EXCERPT) : text;
        return [head, ...body.split('\n').map(l => ('> ' + l).trimEnd())];
      }
      case 'file': return [`File: ${oneLine(r.file && r.file.name) || title || 'untitled'}`];
    }
    return [];
  }

  // instructions are what the dialog's Instructions start with: the task's text, then its deadline,
  // ticket and pull request, then its resources: links, notes quoted whole (their excerpts when the
  // whole would be over the limit, else their titles alone) and files by name. None of it is a list
  // item, which a Code task's item would take for an acceptance criterion.
  function instructions(task) {
    const t = task || {}, ref = t.ref || {}, facts = [];
    if (t.due) facts.push('Due: ' + dueText(t.due));
    if (ref.ticket) facts.push('Ticket: ' + ref.ticket);
    if (ref.pr) facts.push('Pull request: ' + ref.pr);
    const build = mode => {
      const lines = facts.concat(...list(t.resources).map(r => resourceLines(r, mode)));
      return [oneLine(t.text), lines.join('\n')].filter(Boolean).join('\n\n');
    };
    const whole = build('whole');
    if (bytes(whole) <= LIMITS.instructions) return whole;
    const excerpt = build('excerpt');
    return bytes(excerpt) <= LIMITS.instructions ? excerpt : build('title');
  }

  // criteria are the acceptance criteria a Code task's item takes from the instructions (taskspace.go's
  // taskspaceCriteria): their list items outside code fences, at most LIMITS.criteria of at most
  // LIMITS.criterion characters, their white space made single spaces.
  function criteria(text) {
    const out = [];
    let fence = '';
    for (const line of normalize(text).split('\n')) {
      const f = FENCE.exec(line);
      if (f) {
        if (!fence) fence = f[1];
        else if (f[1][0] === fence[0] && f[1].length >= fence.length && !line.slice(f[0].length).trim()) fence = '';
        continue;
      }
      const m = BULLET.exec(line);
      if (fence || !m || out.length === LIMITS.criteria) continue;
      out.push(chars(m[1].trim().split(/\s+/).join(' ')).slice(0, LIMITS.criterion).join(''));
    }
    return out;
  }

  // slugOf is text in kebab case of lower-case letters and digits, the letters translit (the table of
  // web/translit.json) spells in ASCII.
  const slugOf = (text, translit) => chars(text).map(c => (translit && Object.hasOwn(translit, c) ? translit[c] : c)).join('')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

  // spaceName is the folder a task space of title gets before a number makes it unique (taskspace.go's
  // taskspaceSlug): task-<the title in kebab case>, cut after a word to leave room for a -N; a title
  // without letters or digits takes the task's id, and "item-" goes before one of digits only.
  function spaceName(title, id, translit = {}) {
    const room = LIMITS.name - PREFIX.length - SUFFIX_ROOM;
    let s = slugOf(title, translit) || slugOf(id, null) || 'untitled';
    if (/^[0-9]+$/.test(s)) s = 'item-' + s;
    if (s.length > room) {
      let cut = s.slice(0, room);
      const i = cut.lastIndexOf('-');
      if (s[room] !== '-' && i >= Math.floor(room / 2)) cut = cut.slice(0, i);
      s = cut.replace(/-+$/, '');
    }
    return PREFIX + s;
  }

  // spacesDir is the directory the ticket spaces of the dashboard's data sit in, where task spaces go
  // too; '' while it knows none.
  function spacesDir(data) {
    const sp = list(data && data.spaces).find(x => x && typeof x.path === 'string' && x.path.includes('/'));
    return sp ? sp.path.slice(0, sp.path.lastIndexOf('/')) : '';
  }

  // clonesUnder names where the clones are as the dialog says it, " under <clones_dir>" (the
  // profile's dirs.clones), '' without one; noClonesText says there is none to pick, and what then.
  const clonesUnder = () => (P.get().dirs.clones ? ` under ${P.get().dirs.clones}` : '');
  const noClonesText = () => `${P.get().dirs.clones ? `No clones under ${P.get().dirs.clones}` : 'No clones_dir set'}: the ticket session picks its repos`;

  // repoChoices are the repos the Code side offers, the clones (GET /api/taskspaces/repos) in their
  // order, each {name, on}: on for those the task points at, its pull request's repo, the repos of
  // its ticket on the board (data, as /api/dashboard has it) and those its text names (api#175).
  function repoChoices(clones, task, data) {
    const t = task || {}, ref = t.ref || {}, want = new Set();
    const pr = PR_REPO.exec(str(ref.pr));
    if (pr) want.add(pr[1].toLowerCase());
    const ticket = ref.ticket ? list(data && data.tickets).find(x => x && x.key === ref.ticket) : null;
    for (const r of list(ticket && ticket.repos)) if (r && r.name) want.add(str(r.name).toLowerCase());
    for (const m of str(t.text).matchAll(REPO_REF)) want.add(m[1].toLowerCase());
    return [...new Set(list(clones).filter(c => typeof c === 'string' && c))].map(name => ({ name, on: want.has(name.toLowerCase()) }));
  }

  // request checks the dialog's fields as taskspace.go does and makes the body of POST
  // /api/taskspaces, without the task's day and id: {body}, or {message, field} naming the field to
  // fix. fields: {title, kind, instructions, agent, model, effort, repos}, the model and effort
  // already checked; a Code task's agent is claude, whose ticket session it starts, and only a Code
  // task names repos.
  function request(fields) {
    const f = fields || {}, title = oneLine(f.title), n = chars(title).length, text = normalize(f.instructions);
    if (!title) return { message: 'A title is required', field: 'title' };
    if (n > LIMITS.title) return { message: `The title is ${n} characters, at most ${LIMITS.title}`, field: 'title' };
    if (!KINDS.includes(f.kind)) return { message: 'Pick Code, Research or Other', field: 'kind' };
    if (!text) return { message: 'Instructions are required: the work starts from them', field: 'instructions' };
    const size = bytes(text);
    if (size > LIMITS.instructions) return { message: `The instructions are ${size} bytes, at most ${LIMITS.instructions}: shorten them`, field: 'instructions' };
    const code = f.kind === CODE;
    const body = { title, kind: f.kind, instructions: text, agent: !code && f.agent === CODEX ? CODEX : CLAUDE, model: str(f.model), effort: str(f.effort) };
    if (code) {
      body.repos = [...new Set(list(f.repos).map(r => str(r).trim()).filter(Boolean))];
      if (body.repos.length > LIMITS.repos) return { message: `${body.repos.length} repos, at most ${LIMITS.repos}`, field: 'repos' };
    }
    return { body };
  }

  return { KINDS, KIND_LABELS, CODE, LIMITS, kinds, kindOf, titleOf, dueText, instructions, criteria, spaceName, spacesDir, repoChoices, clonesUnder, noClonesText, request, bytes };
})();

if (typeof module !== 'undefined') module.exports = taskworkutil;
