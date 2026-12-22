'use strict';
// wtutil.js: pure helpers of the generated walkthrough (walkthrough.js): the run's event stream,
// its progress lines, the file:line references and code links in answers, which the Agent tab's
// share, what a walkthrough of code tours, and the agents, models and efforts a walkthrough is
// written with, which the Agent tab's chats share (agentutil.js). No DOM or app.js state, so the node
// tests load it; the browser sees it as the global wtutil.

const wtutil = (() => {
  const du = typeof dashutil !== 'undefined' ? dashutil : require('./dashutil.js');
  const LOG_MAX = 400;        // progress lines a run keeps; the oldest go first
  const TEXT_MAX = 512 << 10; // characters of streamed text a run keeps
  const DETAIL_MAX = 140;     // characters of a tool's detail on its progress line
  const ANSWER_KEEP = 64 << 10; // characters of an answer the chat remembers across reloads

  // The agents that write a walkthrough or answer in the Agent tab, as walkthrough.go and agent.go
  // check them: the efforts each takes (claude's --effort values, the model_reasoning_effort values
  // of codex's models) and the models offered by name (agent.go's claudeModels); any other model id
  // can be typed in, and '' leaves the agent's default.
  const AGENTS = ['claude', 'codex'];
  const AGENT_LABELS = { claude: 'Claude', codex: 'Codex' };
  const AGENT_EFFORTS = { claude: du.EFFORTS, codex: du.CODEX_EFFORTS };
  const AGENT_MODELS = {
    claude: [
      { id: 'claude-opus-5-5', label: 'Opus 5.5' },
      { id: 'claude-fable-5-1', label: 'Fable 5.1' },
      { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5' },
      { id: 'claude-haiku-5-5', label: 'Haiku 5.5' },
    ],
    codex: [],
  };

  const str = v => (v == null ? '' : String(v));
  const clip = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);

  // ---- the event stream (GET /api/walkthrough/events)

  // sseParser returns feed(chunk) → the messages {event, data, id} the chunk completes, by the
  // EventSource rules: lines end in CR, LF or CRLF, data lines join with LF, lines starting with a
  // colon are comments, and a blank line dispatches the message.
  function sseParser() {
    let buf = '', data = null, event = '', id = '';
    return chunk => {
      buf += chunk;
      const out = [];
      for (;;) {
        const m = /\r\n|\r|\n/.exec(buf);
        if (!m || (m[0] === '\r' && m.index === buf.length - 1)) break; // the CR may be half a CRLF
        const line = buf.slice(0, m.index);
        buf = buf.slice(m.index + m[0].length);
        if (!line) {
          if (data) out.push({ event: event || 'message', data: data.join('\n'), id });
          data = null;
          event = '';
          continue;
        }
        if (line[0] === ':') continue;
        const c = line.indexOf(':');
        const field = c < 0 ? line : line.slice(0, c);
        let value = c < 0 ? '' : line.slice(c + 1);
        if (value[0] === ' ') value = value.slice(1);
        if (field === 'data') (data = data || []).push(value);
        else if (field === 'event') event = value;
        else if (field === 'id' && !value.includes('\0')) id = value;
      }
      return out;
    };
  }

  // parseEvent decodes a message's JSON event; a named SSE event stands in for a missing type.
  function parseEvent(msg) {
    let ev;
    try { ev = JSON.parse(msg.data); } catch { return null; }
    if (!ev || typeof ev !== 'object' || Array.isArray(ev)) return null;
    if (!ev.type && msg.event && msg.event !== 'message') ev.type = msg.event;
    return typeof ev.type === 'string' ? ev : null;
  }

  // replayFilter serves one connection to a job's stream. The server replays a job's events to every
  // new reader, so after a dropped connection the page reads from the start again: fresh() is
  // false for the messages job.seen counts as handled, and counts the others.
  function replayFilter(job) {
    let n = 0;
    return () => {
      if (++n <= job.seen) return false;
      job.seen = n;
      return true;
    };
  }

  // ---- a run (a generation or an answer) folded from its events

  const newRun = () => ({ log: [], dropped: 0, text: '', tools: 0, done: null });

  function addLine(run, entry) {
    const last = run.log[run.log.length - 1];
    if (entry.kind === 'status' && last && last.kind === 'status' && last.text === entry.text) return;
    run.log.push(entry);
    if (run.log.length > LOG_MAX) { run.log.shift(); run.dropped++; }
  }

  // fold applies one event to a run: status and tool events become progress lines, text deltas
  // add up, and done records the outcome, a generation's with the conversation and the time its
  // walkthrough was recorded with. Nothing changes a finished run.
  function fold(run, ev) {
    if (!ev || run.done) return run;
    if (ev.type === 'status') addLine(run, { kind: 'status', text: str(ev.text) });
    else if (ev.type === 'tool') { run.tools++; addLine(run, { kind: 'tool', name: str(ev.name), detail: ev.detail, path: str(ev.path), glob: str(ev.glob) }); }
    else if (ev.type === 'text' && typeof ev.delta === 'string') {
      if (run.text.length < TEXT_MAX) run.text += ev.delta.slice(0, TEXT_MAX - run.text.length);
    } else if (ev.type === 'done') {
      run.done = {
        ok: ev.ok === true, error: str(ev.error), lost: ev.lost === true, finishable: ev.finishable === true,
        tour: ev.tour && typeof ev.tour === 'object' ? ev.tour : null, encoded: str(ev.encoded),
        sessionId: str(ev.sessionId), generatedAt: str(ev.generatedAt), answer: typeof ev.answer === 'string' ? ev.answer : null,
      };
    }
    return run;
  }

  // ---- progress lines

  // toolDetail is the short form of a tool event's detail: paths inside the project lose its root,
  // and the root itself becomes ".".
  function toolDetail(detail, root) {
    let s = detail;
    if (s && typeof s === 'object') s = s.file_path || s.pattern || s.command || s.skill || s.path || s.query || s.url || s.description || '';
    s = str(s).replace(/\s+/g, ' ').trim();
    const r = str(root).replace(/\/+$/, '');
    if (r) s = s.replace(new RegExp(r.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?:/|(?=[\\s"\'`;)]|$))', 'g'), m => (m.endsWith('/') ? '' : '.'));
    return clip(s, DETAIL_MAX);
  }

  // mcpTool reads an MCP tool's name, mcp__<server>__<tool>, a plugin's server being
  // plugin_<plugin>_<server> as agentplugins.go's agentMCPRule names it, the plugin's name taken to
  // hold no _ (Claude Code's plugins are named in kebab-case): {tool, server, plugin}, plugin '' for
  // a server of no plugin; null for any other name.
  function mcpTool(name) {
    const m = /^mcp__(.+?)__(.+)$/.exec(str(name));
    if (!m) return null;
    const p = /^plugin_([^_]+)_(.+)$/.exec(m[1]);
    return p ? { tool: m[2], server: p[2], plugin: p[1] } : { tool: m[2], server: m[1], plugin: '' };
  }

  // MCP_FIELDS are the fields of an MCP tool's input that tell best what a call asks, the most telling
  // first, as walkthrough.go's mcpDetail picks them; MCP_SHORT is the longest value taken for want of
  // them.
  const MCP_FIELDS = ['query', 'jql', 'sql', 'q', 'key', 'id', 'number', 'repo', 'path'];
  const MCP_SHORT = 80;

  // mcpDetail is what an MCP tool's call asks, out of its input: the first of MCP_FIELDS it gives a
  // string or a number, else the first short one; '' for none.
  function mcpDetail(input) {
    if (!isObj(input)) return '';
    const scalar = v => (typeof v === 'string' ? v.trim() : typeof v === 'number' && isFinite(v) ? String(v) : '');
    const told = MCP_FIELDS.map(k => scalar(input[k])).find(Boolean);
    return told || Object.values(input).map(scalar).find(s => s && [...s].length <= MCP_SHORT) || '';
  }

  // mcpLine says what an MCP tool's call does: "search on logs (acme-observability): “error 502 api”",
  // the plugin left out when it is named as its server.
  function mcpLine(t, d) {
    const plugin = t.plugin && t.plugin !== t.server ? ` (${t.plugin})` : '';
    return `${t.tool} on ${t.server}${plugin}` + (d ? `: “${d}”` : '');
  }

  // GATE_SYSTEMS name what a read through Workbench's gate reads, by the program it runs.
  const GATE_SYSTEMS = { twg: 'Jira', gh: 'GitHub' };

  // gateRead reads a command that runs a read through Workbench's gate, <workbench> agent-read twg|gh
  // <read> (agentreads.go): {system, read}, the read without the binary's path; null for any other
  // command.
  function gateRead(detail) {
    const s = str(detail && typeof detail === 'object' ? detail.command : detail).replace(/\s+/g, ' ').trim();
    const m = /^(?:"[^"]*"|'[^']*'|\S+) agent-read (twg|gh)(?: (.*))?$/.exec(s);
    return m ? { system: GATE_SYSTEMS[m[1]], read: m[2] || '' } : null;
  }

  // searchScope says where a search looked, from a tool event's path and glob: " in *.go files
  // under api", " in api", or "" for every file of the project.
  function searchScope(where, root) {
    const w = where || {}, g = toolDetail(w.glob), p = toolDetail(w.path, root);
    const dir = p === '.' ? '' : p;
    if (g) return ` in ${g} files` + (dir ? ' under ' + dir : '');
    return dir ? ' in ' + dir : '';
  }

  const TOOL_LINES = {
    Read: d => (d ? 'Reading ' + d : 'Reading a file'),
    NotebookRead: d => (d ? 'Reading ' + d : 'Reading a notebook'),
    Grep: (d, scope) => (d ? `Searching for “${d}”` : 'Searching') + scope,
    Glob: (d, scope) => (d ? 'Finding files matching ' + d : 'Finding files') + scope,
    LS: d => (d ? 'Listing ' + d : 'Listing files'),
    Bash: d => (d ? 'Running ' + d : 'Running a command'),
    Skill: d => (d ? 'Loading the skill ' + d : 'Loading a skill'),
  };

  // toolLine says what a tool call does, e.g. "Reading server/x.go", "Running git diff main",
  // "Reading Jira: jira workitem get PROJ-123" (a read through Workbench's gate), "search on logs
  // (acme-observability): “error 502 api”" (an MCP tool's call, its detail what the server picked out
  // of its input, or the input itself) or, with where ({path, glob} of its event), "Searching for
  // “TODO” in *.go files under api".
  function toolLine(name, detail, root, where) {
    const mcp = mcpTool(name);
    if (mcp) return mcpLine(mcp, toolDetail(isObj(detail) ? mcpDetail(detail) : detail, root));
    const gate = name === 'Bash' ? gateRead(detail) : null;
    if (gate) return `Reading ${gate.system}` + (gate.read ? ': ' + toolDetail(gate.read, root) : '');
    const d = toolDetail(detail, root);
    const line = TOOL_LINES[name];
    return line ? line(d, searchScope(where, root)) : [name || 'Working', d].filter(Boolean).join(': ');
  }

  // times words how often something was done: once, twice, 3 times.
  const times = n => (n === 1 ? 'once' : n === 2 ? 'twice' : n + ' times');

  // toolSummary sums up an answer's tool calls once it is done: "Read 2 files, searched once, read
  // Jira twice, loaded 1 skill, queried 3 tools", the files, skills and MCP tools each counted once.
  function toolSummary(log) {
    const read = new Set(), skills = new Set(), queried = new Set(), gate = { Jira: 0, GitHub: 0 };
    let search = 0, run = 0, other = 0;
    for (const l of log || []) {
      if (!l || l.kind !== 'tool') continue;
      const g = l.name === 'Bash' ? gateRead(l.detail) : null;
      if (l.name === 'Read' || l.name === 'NotebookRead') read.add(toolDetail(l.detail));
      else if (l.name === 'Grep' || l.name === 'Glob' || l.name === 'LS') search++;
      else if (g) gate[g.system]++;
      else if (l.name === 'Bash') run++;
      else if (l.name === 'Skill') skills.add(toolDetail(l.detail));
      else if (mcpTool(l.name)) queried.add(l.name);
      else other++;
    }
    const parts = [];
    if (read.size) parts.push('read ' + plural(read.size, 'file'));
    if (search) parts.push('searched ' + times(search));
    for (const [system, n] of Object.entries(gate)) if (n) parts.push(`read ${system} ${times(n)}`);
    if (skills.size) parts.push('loaded ' + plural(skills.size, 'skill'));
    if (queried.size) parts.push('queried ' + plural(queried.size, 'tool'));
    if (run) parts.push('ran ' + plural(run, 'command'));
    if (other) parts.push('used ' + plural(other, 'other tool'));
    const s = parts.join(', ');
    return s && s[0].toUpperCase() + s.slice(1);
  }

  // narration is what a run's text says outside code fences: its last line, and whether the text
  // is inside a fence now (the walkthrough's JSON being written).
  function narration(text) {
    const parts = str(text).split('```');
    const writing = parts.length % 2 === 0;
    for (let i = parts.length - (writing ? 2 : 1); i >= 0; i -= 2) {
      const lines = parts[i].split('\n').map(l => l.trim()).filter(Boolean);
      if (lines.length) return { line: clip(lines[lines.length - 1], 240), writing };
    }
    return { line: '', writing };
  }

  // closeFence closes a code fence a streaming answer has opened but not closed yet, so the part
  // shown meanwhile renders as code.
  const closeFence = md => (((str(md).match(/```/g) || []).length % 2) ? md + '\n```' : str(md));

  // elapsed formats a duration as m:ss.
  function elapsed(ms) {
    const s = Math.max(0, Math.floor((+ms || 0) / 1000));
    return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  }

  // ---- references in answers

  // A path with an extension, then :line or #Lline, an optional range end and column:
  // server/x.go:42, ./a/b.ts:3-9, x.go#L10-L20, /abs/y.go:7:12.
  const REF = /(^|[\s([{<"'“‘,;=])(\/?(?:[\w.@+~-]+\/)*[\w@+~-][\w.@+~-]*\.[A-Za-z][A-Za-z0-9]{0,9})(?::|#L)(\d+)(?:[-–]L?(\d+))?(?::\d+)?(?![\w/])/g;

  // findRefs finds the file:line references in a text: [{start, end, path, line, endLine, target}],
  // target in the form the walkthrough's code links use (path:42 or path:42-50).
  function findRefs(text) {
    const out = [];
    for (const m of str(text).matchAll(REF)) {
      const a = +m[3], b = m[4] ? +m[4] : 0;
      if (!a) continue;
      const end = b > a ? b : 0;
      out.push({ start: m.index + m[1].length, end: m.index + m[0].length, path: m[2], line: a, endLine: end, target: m[2] + ':' + a + (end ? '-' + end : '') });
    }
    return out;
  }

  // normPath resolves . and .. segments.
  function normPath(p) {
    const abs = p.startsWith('/'), out = [];
    for (const s of p.split('/')) {
      if (!s || s === '.') continue;
      if (s !== '..') out.push(s);
      else if (out.length && out[out.length - 1] !== '..') out.pop();
      else if (!abs) out.push('..');
    }
    return (abs ? '/' : '') + out.join('/');
  }

  // resolveRefs lists the places a code link target ("L42", "L42-L50", "path:42", "path:42-50") may
  // mean, most likely first, as absolute paths and 0-based lines {path, a, b}: a bare line is in the
  // step's file, a bare file name next to it or else at the project root (as walkthrough notes
  // resolve theirs, then the root), any other relative path under the project root.
  function resolveRefs(target, { root = '', stepPath = '' } = {}) {
    const m = /^(?:(.+):)?L?(\d+)(?:-L?(\d+))?$/.exec(str(target));
    if (!m || !+m[2]) return [];
    const r = root.replace(/\/+$/, '');
    let paths = [stepPath];
    if (m[1]) {
      const f = m[1].replace(/^(?:\.\/)+/, '');
      if (f.startsWith('/')) paths = [f];
      else if (!f.includes('/') && stepPath) paths = [stepPath.slice(0, stepPath.lastIndexOf('/')) + '/' + f, r && r + '/' + f];
      else paths = [r && r + '/' + f];
    }
    const a = +m[2] - 1, b = m[3] ? Math.max(a, +m[3] - 1) : a;
    return [...new Set(paths.filter(Boolean).map(normPath))].map(path => ({ path, a, b }));
  }

  // resolveRef is the most likely place a code link target means, null for none.
  const resolveRef = (target, ctx) => resolveRefs(target, ctx)[0] || null;

  // codeTarget is the code a link's href names, as a walkthrough's note or an answer links code
  // (L42, L40-L52, path/to/file.go:42, path:40-52, x.go#L10-L20), in the form resolveRefs takes; ''
  // for any other href.
  function codeTarget(href) {
    const s = str(href);
    if (/^(?:[\w./-]+:)?L?\d+(?:-L?\d+)?$/.test(s)) return s;
    const refs = findRefs(s);
    return refs.length === 1 && refs[0].start === 0 && refs[0].end === s.length ? refs[0].target : '';
  }

  // ---- walkthroughs of code (walkthrough.go's mode code), of an answer of a question's chat

  const CODE = 'code';

  // walkTarget is what a walkthrough is of, out of a walkthrough, a generation's job or what the tab
  // kept: a walkthrough of code's mode, conversation and answer, and its topic, the question that
  // answer answers, which the page names it by; {} for the walkthrough of the changes. Writing a
  // walkthrough again asks for its target, and the tab shows the walkthrough of one (wt.view).
  function walkTarget(cur) {
    return cur && cur.mode === CODE ? { mode: CODE, conversation: str(cur.conversation), answer: str(cur.answer), topic: str(cur.topic) } : {};
  }

  // walkAbout names what a walkthrough of code tours: the answer to its topic, the question that
  // answer answers; '' for a walkthrough of the changes.
  function walkAbout(cur) {
    if (!cur || cur.mode !== CODE) return '';
    const topic = str(cur.topic).trim();
    return topic ? `the answer to “${topic}”` : 'an answer';
  }

  // walkQuery is what GET /api/walkthrough/current and POST /api/walkthrough/ask name a walkthrough
  // by besides its project: a walkthrough of code's mode, conversation and answer; nothing for the
  // walkthrough of the changes.
  const walkQuery = cur => (cur && cur.mode === CODE ? { mode: CODE, conversation: str(cur.conversation), answer: str(cur.answer) } : {});

  // sameWalk reports whether two of what walkTarget gives are of one walkthrough, whatever their
  // topics.
  const sameWalk = (a, b) => JSON.stringify(walkQuery(a)) === JSON.stringify(walkQuery(b));

  // talksOf are the chats a workspace keeps about its walkthroughs, each its conversation's ({talks},
  // or the one chat kept before walkthroughs of code): [{session, walk, msgs}], a chat of no
  // conversation left out.
  function talksOf(saved) {
    const s = saved && typeof saved === 'object' ? saved : {};
    return (Array.isArray(s.talks) ? s.talks : [s]).filter(t => t && typeof t === 'object' && str(t.session))
      .map(t => ({ session: str(t.session), walk: str(t.walk), msgs: Array.isArray(t.msgs) ? t.msgs : [] }));
  }

  // ---- the walkthrough shown (app.js's S.tour) and its workspace

  // belongs reports whether a loaded walkthrough's files lie in the project at root.
  const belongs = (t, root) => !!(t && root && Array.isArray(t.steps) && t.steps.some(s => s && typeof s.path === 'string' && s.path.startsWith(root.replace(/\/+$/, '') + '/')));

  // stepContext is the step a question is about, as POST /api/walkthrough/ask takes it: the shown
  // step's 0-based index, title, file (as the walkthrough names it) and lines.
  function stepContext(t) {
    if (!t || !Array.isArray(t.steps) || !t.steps.length) return null;
    const index = Math.max(0, Math.min(t.steps.length - 1, Math.floor(+t.step || 0)));
    const s = t.steps[index] || {};
    return { index, title: str(s.title), file: str(s.rel), lines: str(s.lines) };
  }

  // ---- responses

  // jobId takes the job out of {job: id} or {job: {id}}; '' for none.
  const jobId = body => {
    const j = body && body.job;
    return typeof j === 'string' ? j : j && typeof j.id === 'string' ? j.id : '';
  };

  // runningOf is the generation GET /api/walkthrough/current says runs for the workspace (its
  // running: the job, its kind and what it writes) when it writes the walkthrough view shows: {id,
  // target}; null without one, and for one of another walkthrough.
  function runningOf(body, view) {
    const r = body && typeof body === 'object' ? body.running : null;
    const id = jobId(r);
    if (!id || r.kind !== 'generate') return null;
    const target = walkTarget(r);
    return sameWalk(target, view) ? { id, target } : null;
  }

  // currentOf takes the walkthrough out of GET /api/walkthrough/current's body, or the
  // {current} of POST /api/walkthrough/generate; null without one.
  function currentOf(body) {
    const c = body && body.current && typeof body.current === 'object' ? body.current : body;
    return c && typeof c === 'object' && typeof c.encoded === 'string' && c.encoded ? c : null;
  }

  // errorText is a failed request's message, r being {status, json, text}.
  function errorText(r) {
    const j = r && r.json;
    const s = str((j && (j.error || j.detail || j.message)) || (r && r.text)).trim();
    return s || (r && r.status ? 'HTTP ' + r.status : 'request failed');
  }

  // keepChat is what a workspace's chat remembers across reloads: the last max questions, their
  // answers capped, and the job of an answer still streaming, so the page can follow it again.
  function keepChat(msgs, max = 30) {
    return (Array.isArray(msgs) ? msgs : []).filter(m => m && typeof m.q === 'string').slice(-max).map(m => ({
      q: m.q, step: m.step && typeof m.step === 'object' ? m.step : null, stepPath: str(m.stepPath),
      a: str(m.a).slice(0, ANSWER_KEEP), state: ['sending', 'streaming', 'done', 'error', 'stopped'].includes(m.state) ? m.state : 'done',
      error: str(m.error), job: str(m.job), tools: str(m.tools),
    }));
  }

  // sameConversation reports whether a walkthrough (GET /api/walkthrough/current) goes on with the
  // conversation a chat was kept for, {session, walk}: it has that conversation id, or it is that
  // very walkthrough (generatedAt) under the new id an answer continued the conversation under.
  function sameConversation(kept, cur) {
    const session = str(cur && cur.sessionId), walk = str(cur && cur.generatedAt);
    return session === str(kept && kept.session) || (!!walk && walk === str(kept && kept.walk));
  }

  // ---- agents, models and efforts

  // agentOf is the agent of a chat or a walkthrough: claude unless codex.
  const agentOf = v => (AGENTS.includes(v) ? v : 'claude');
  const agentLabel = v => AGENT_LABELS[agentOf(v)];
  // effortsOf are the efforts agent takes, its own default aside.
  const effortsOf = agent => AGENT_EFFORTS[agentOf(agent)];
  // effortOf is an effort agent takes, else '' for its default.
  const effortOf = (agent, e) => (effortsOf(agent).includes(e) ? e : '');
  // effortLabel names an effort in a menu or a picker, in sentence case as New ticket session's Effort row
  // does (X-high for xhigh), Default for '' (the agent's own); the effort itself stays as it is (Z7-14).
  const effortLabel = e => (!e ? 'Default' : e === 'xhigh' ? 'X-high' : e.charAt(0).toUpperCase() + e.slice(1));
  // modelsOf are the models agent is offered by name, {id, label}.
  const modelsOf = agent => AGENT_MODELS[agentOf(agent)];
  // modelOf is a model id as a chat or a walkthrough keeps it, trimmed: one validModel takes that
  // does not read as an option, else '' for the default.
  const modelOf = v => {
    const s = typeof v === 'string' ? v.trim() : '';
    return s && du.validModel(s) && s[0] !== '-' ? s : '';
  };
  // modelName names a model id: one offered by name by its label, any other by itself.
  const modelName = (agent, id) => { const m = modelsOf(agent).find(x => x.id === id); return m ? m.label : str(id); };
  // modelLabel is what a model picker shows for id: its name, or for the default ('') 'Default', or
  // 'Default (gpt-6-astra)' when known names the model the default runs.
  const modelLabel = (agent, id, known = '') => (id ? modelName(agent, id) : known ? `Default (${modelName(agent, known)})` : 'Default');

  // modelChoices are the items of a model menu for agent, model the one picked and known the model
  // its default runs: {id, label, sub?, on}, the default first, then the models offered by name and
  // a custom model id picked.
  function modelChoices(agent, model, known = '') {
    const m = modelOf(model), named = modelsOf(agent);
    const out = [{ id: '', label: modelLabel(agent, '', known), on: !m }];
    for (const n of named) out.push({ id: n.id, label: n.label, sub: n.id, on: m === n.id });
    if (m && !named.some(n => n.id === m)) out.push({ id: m, label: m, sub: 'custom', on: true });
    return out;
  }

  // runOf is what a run asks for, as a generation sends it and a walkthrough's record keeps it:
  // {agent, model, effort}, each checked.
  function runOf(v) {
    const agent = agentOf(v && v.agent);
    return { agent, model: modelOf(v && v.model), effort: effortOf(agent, v && v.effort) };
  }

  // runLabel names what writes a walkthrough, or wrote one: "Opus 5.5 · high", "Codex · xhigh",
  // "Claude"; a model offered by name stands for its agent.
  function runLabel(v) {
    const r = runOf(v), named = modelsOf(r.agent).some(m => m.id === r.model);
    return [...(named ? [modelName(r.agent, r.model)] : [agentLabel(r.agent), r.model]), r.effort].filter(Boolean).join(' · ');
  }

  // walkSettings reads wt.settings, what the viewer generates walkthroughs with: the agent, and each
  // agent's model and effort, so that switching agents keeps both picks: {agent, claude: {model,
  // effort}, codex: {model, effort}}.
  function walkSettings(stored) {
    const s = isObj(stored) ? stored : {}, out = { agent: agentOf(s.agent) };
    for (const a of AGENTS) {
      const p = isObj(s[a]) ? s[a] : {};
      out[a] = { model: modelOf(p.model), effort: effortOf(a, p.effort) };
    }
    return out;
  }

  // walkPick is what a generation asks for under settings: {agent, model, effort}.
  const walkPick = s => { const w = walkSettings(s); return { agent: w.agent, ...w[w.agent] }; };

  // pickWalk is settings with patch applied: {agent}, or {model} or {effort} of the agent picked.
  function pickWalk(s, patch) {
    const w = walkSettings(s), p = isObj(patch) ? patch : {};
    if ('agent' in p) w.agent = agentOf(p.agent);
    const a = w.agent;
    if ('model' in p) w[a] = { ...w[a], model: modelOf(p.model) };
    if ('effort' in p) w[a] = { ...w[a], effort: effortOf(a, p.effort) };
    return w;
  }

  // modelDefaults reads GET /api/agent/models: what each agent's default model runs, as far as the
  // server knows: own, the model its config sets (codex's config.toml), which a walkthrough's default
  // runs, and agent, the agent_model or codex_model an Agent chat's default asks for instead; each a
  // model id or ''.
  function modelDefaults(body) {
    const out = {};
    for (const a of AGENTS) {
      const d = isObj(body) && isObj(body[a]) ? body[a] : {};
      out[a] = { own: modelOf(d.own), agent: modelOf(d.agent) };
    }
    return out;
  }

  // ---- the Walkthrough pane (D39): its steps are rows that open in place

  const baseName = p => str(p).split('/').pop();
  // stepLoc is a step's place as its row says it: "api.ts:23"; '' for a step without a file.
  const stepLoc = st => (st && (st.rel || st.file) ? `${baseName(st.rel || st.file)}${st.lines ? ':' + st.lines : ''}` : '');
  // stepState is the tone of a step's numbered pin: on (the step the editor shows), ok (seen), ''.
  function stepState(tour, i) {
    if (!tour) return '';
    if (i === tour.step) return 'on';
    return tour.visited && tour.visited.has(i) ? 'ok' : '';
  }
  // headModel is the pane head of a walkthrough: its title, "2 of 4", and whether ‹ and › have a step.
  function headModel(tour) {
    const n = tour && Array.isArray(tour.steps) ? tour.steps.length : 0;
    if (!n) return { title: 'Walkthrough', pos: '', prev: false, next: false, prevTip: '', nextTip: '', label: '' };
    const at = Math.max(0, Math.min(n - 1, +tour.step || 0));
    // the head shows no count (the list's selected row says it): its chevrons name the step they go to
    return { title: str(tour.title).trim() || 'Walkthrough', pos: `${at + 1} of ${n}`, prev: at > 0, next: at < n - 1,
      prevTip: at > 0 ? `Previous step · ${at} of ${n} (K, Shift+F8)` : 'First step', nextTip: at < n - 1 ? `Next step · ${at + 2} of ${n} (J, F8)` : 'Last step', label: `Step ${at + 1} of ${n}` };
  }
  // summaryLine is the pane's collapsed line (pa-scale, D43): "Step 2 of 4"; '' with no walkthrough.
  const summaryLine = tour => { const m = headModel(tour); return m.pos ? `Step ${m.pos}` : ''; };
  // noteModel is the step's note in the editor: its place once ("2 of 4"; the title carries no number,
  // the pane's list numbers the steps) and its buttons, Back and Next always there (off at the ends, so
  // they never move under the pointer) and Ask only when the walkthrough has a conversation to ask.
  function noteModel(tour, { ask = false } = {}) {
    const m = headModel(tour);
    const buttons = [{ id: 'back', label: 'Back', key: 'K', tip: 'The step before (Shift+F8)', on: m.prev }, { id: 'next', label: 'Next', key: 'J', tip: 'The next step (F8)', on: m.next }];
    if (ask) buttons.push({ id: 'ask', label: 'Ask', key: 'C', tip: 'Ask about this step', on: true, quiet: true });
    return { pos: m.pos, ask: !!ask, buttons };
  }
  // stepAct is what a gesture does to the steps (D44: the steps are the list, the editor is where a
  // step is read), {step, n} being the step the editor shows and the count: a click or Enter on row i
  // moves the editor there ({go}; Enter hands it the keyboard too), next and prev move it one step on
  // or back, close leaves for the editor ({leave}).
  function stepAct({ step = 0, n = 0 } = {}, how, i = -1) {
    if (how === 'click' || how === 'enter') return i < 0 || i >= n ? {} : { go: i, ...(how === 'enter' ? { focus: true } : {}) };
    if (how === 'next' || how === 'prev') {
      if (!n) return {};
      const to = Math.max(0, Math.min(n - 1, step + (how === 'next' ? 1 : -1)));
      return to === step ? {} : { go: to };
    }
    return how === 'close' ? { leave: true } : {};
  }
  // shortNote is the one short line of a step's note the pane keeps (the whole note is read in the
  // editor, at its line): its first sentence as plain text, on one line, cut with … past max (the
  // pane passes Infinity: its column does the cutting, so a wide pane shows it whole).
  function shortNote(note, max = 110) {
    const plain = String(note == null ? '' : note).replace(/```[\s\S]*?(```|$)/g, ' ').replace(/!\[[^\]]*\]\([^)]*\)/g, ' ').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+[.)])\s+/gm, '').replace(/(\*\*|__|`|~~)/g, '').replace(/(^|\s)[*_]([^*_\n]+)[*_](?=\s|[.,;:!?]|$)/g, '$1$2');
    const para = plain.split(/\n\s*\n/).map(x => x.replace(/\s+/g, ' ').trim()).find(Boolean) || '';
    const m = /^.*?[.!?](?=\s|$)/.exec(para), line = m && m[0].length >= 12 ? m[0] : para;
    return line.length > max ? line.slice(0, max - 1).replace(/[\s,;:.]+$/, '') + '…' : line;
  }
  // stepRepo names where a step's file lives, for the steps table: the first folder of its relative
  // path (a workspace's repo); '' for a file at the root or an absolute path.
  function stepRepo(st) {
    const rel = String((st && st.rel) || '').replace(/^\.\//, '');
    return rel.startsWith('/') || !rel.includes('/') ? '' : rel.split('/')[0];
  }
  // noteLine is the editor line (from 1) a step's note goes under: the line before the first of the
  // step's ranges ([[a, b]] from 0), so the note stands over the code it is about and both are in
  // view however long the range is; 0, the file's top, with none or a range that starts there.
  function noteLine(ranges) {
    const all = (Array.isArray(ranges) ? ranges : []).filter(r => Array.isArray(r) && r.length >= 2);
    return all.length ? Math.max(0, Math.min(...all.map(r => +r[0] || 0))) : 0;
  }
  // noteScroll is where an editor scrolls to so a step's note and the start of its code both show:
  // null while they do. noteTop is the note's top and codeBottom the bottom of the range's first line,
  // in the editor's scroll space; scrollTop and height are the editor's.
  function noteScroll({ noteTop = 0, codeBottom = 0, scrollTop = 0, height = 0, pad = 8 } = {}) {
    if (noteTop >= scrollTop + pad && codeBottom <= scrollTop + height) return null;
    return Math.max(0, noteTop - pad);
  }
  // paneKey is what a key of the pane's own does beyond the shared row's: C asks about the step, O
  // shows it in the editor; '' in a field and with a modifier.
  function paneKey(e, { field = false } = {}) {
    if (field || e.ctrlKey || e.metaKey || e.altKey) return '';
    return { c: 'ask', C: 'ask', o: 'show', O: 'show' }[e.key] || '';
  }
  // otherTours are the saved walkthroughs but the one shown (raw), those of the project pid first. One
  // saved twice (the same steps: the same encoding) is listed once, its newest save (the list comes
  // newest first).
  function otherTours(tours, raw, pid) {
    const seen = new Set();
    const all = (Array.isArray(tours) ? tours : []).filter(t => isObj(t) && t.encoded && t.encoded !== raw && !seen.has(t.encoded) && !!seen.add(t.encoded));
    return [...all.filter(t => t.project === pid), ...all.filter(t => t.project !== pid)];
  }

  return {
    stepLoc, stepState, headModel, noteModel, summaryLine, stepAct, shortNote, stepRepo, noteLine, noteScroll, paneKey, otherTours,
    LOG_MAX, AGENTS, CODE, sseParser, parseEvent, replayFilter, newRun, fold, toolDetail, mcpTool, mcpDetail, gateRead, toolLine, toolSummary, narration, closeFence, elapsed,
    findRefs, normPath, resolveRefs, resolveRef, codeTarget, walkTarget, walkAbout, walkQuery, sameWalk, talksOf, belongs, stepContext, jobId, runningOf, currentOf, errorText,
    keepChat, sameConversation,
    agentOf, agentLabel, effortsOf, effortOf, effortLabel, modelsOf, modelOf, modelName, modelLabel, modelChoices, runOf, runLabel, walkSettings, walkPick,
    pickWalk, modelDefaults,
  };
})();

if (typeof module !== 'undefined') module.exports = wtutil;
