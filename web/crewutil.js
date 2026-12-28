'use strict';
// crewutil.js (CREW): pure helpers of the workspace header, agent controls and start: the stage
// notes, Next, the live status line, the primary per state, the agent feed and the start's
// consequence. No DOM, so node tests load it.

const crewutil = (() => {
  const S = typeof steputil !== 'undefined' ? steputil : require('./steputil.js');
  const str = v => (v == null ? '' : String(v));
  const list = v => (Array.isArray(v) ? v : []);
  const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;

  const PERSONA = { ticket: 'My ticket', stack: 'My ticket', review: 'PR review', 'review-request': 'PR review', ask: 'Investigation', task: 'Scratch', nt: 'My ticket', project: '' };

  // persona is the header's word for what kind of work a workspace is.
  const persona = item => PERSONA[(item || {}).kind] ?? '';

  const STEP_VERB = { research: 'research', plan: 'plan', implement: 'implement + test', qa: 'QA', review: 'review', ship: 'ship' };

  // isSignIn tells an exit reason that a new sign-in fixes.
  const isSignIn = reason => /sign-in|login|oauth|token/i.test(str(reason));

  // stageNotes are the notes the stepper shows beside the current step, from what is known of the
  // workspace (data): {activity, starting, planVersion, qaRun, prs, merging}. Review's note is the
  // inventory's (steputil.reviewNote), numbered by the last round sent.
  function stageNotes(item, data) {
    const it = item || {}, d = data || {}, a = d.activity || {};
    const cur = (it.stage && it.stage.cur) || '';
    const sub = a.subagents || {};
    const notes = {};
    if (cur === 'research') {
      if (d.starting) notes.research = 'starting';
      else if (+sub.total > 0) notes.research = `${+sub.done || 0} of ${+sub.total} agents done`;
    }
    if (cur === 'plan' && +d.planVersion > 0) notes.plan = `v${+d.planVersion} ready`;
    if (cur === 'implement' && +it.changed > 0) notes.implement = `${plural(+it.changed, 'file')} so far`;
    if (cur === 'qa' && +d.qaRun > 0) notes.qa = `QA run ${+d.qaRun}`;
    if (cur === 'ship' && (d.merging || +d.prs > 0)) notes.ship = d.merging ? 'merging' : 'PRs open';
    return notes;
  }

  const RAN = new Set(['research', 'implementing', 'verifying']);
  const statusOf = it => str((it.ticket && (it.ticket.status || it.ticket.column)) || (it.card && it.card.lane));

  // isGone tells a ticket whose agent has work to do and no session at all: it stopped, whatever
  // closed it.
  const neverRan = S.neverRan;
  const isGone = (item, data) => { const it = item || {}, d = data || {}; return !!it.key && !!d.loaded && !d.session && !d.pending && RAN.has(statusOf(it)) && !neverRan(it); };

  const pendingStart = d => d.pending === 'none' || d.pending === 'exited';

  // nextFor is Next, actor-aware: you (orange), agent, waiting on others, stopped (red) or none.
  function nextFor(item, data) {
    const it = item || {}, d = data || {}, a = d.activity || {};
    if (pendingStart(d)) return d.pending === 'exited' ? { actor: 'stopped', text: 'Stopped: resume the agent' } : { actor: 'you', text: 'You: confirm start' };
    if (a.dead || it.state === 'fail') {
      return { actor: 'stopped', text: isSignIn(a.exitReason) ? 'Stopped: sign in again, then resume' : 'Stopped: resume the agent' };
    }
    const ask = list(it.asks).find(x => x && (x.state == null || x.state === 'open'));
    if (ask) return { actor: 'you', text: 'You: ' + str(ask.title) };
    const cur = (it.stage && it.stage.cur) || '';
    if (it.state === 'work') {
      const sub = a.subagents || {};
      const step = STEP_VERB[cur] || 'working';
      const of = cur === 'research' && +sub.total > 0 ? `, ${+sub.done || 0} of ${+sub.total}` : '';
      return { actor: 'agent', text: `Agent: ${step}${of}` };
    }
    if (it.state === 'you' || it.state === 'waitYou') return { actor: 'you', text: 'You: ' + (str(it.status) || (cur === 'review' ? 'review hand-off' : 'your turn')) };
    if (it.state === 'wait') return { actor: 'others', text: 'Waiting: ' + (str(it.status) || 'on others') };
    if (it.state === 'done') return { actor: 'none', text: 'Done' };
    return { actor: 'none', text: '' };
  }

  // statusLine is the header's one live line: {state, text}. A dead pane is red with why it ended
  // and what was kept; a pause asked for says so until the turn ends; a working agent shows its
  // last tool call or line.
  function statusLine(item, data) {
    const it = item || {}, d = data || {}, a = d.activity || {};
    if (a.dead) {
      const code = a.exitCode == null ? '' : ' ' + a.exitCode;
      const why = a.exitReason ? ` (${a.exitReason})` : '';
      const kept = +it.changed > 0 ? ` · ${plural(+it.changed, 'changed file')} kept` : '';
      return { state: 'fail', text: `claude exited${code}${why}${kept}` };
    }
    if (pendingStart(d)) return d.pending === 'exited' || (RAN.has(statusOf(it)) && !neverRan(it)) ? { state: 'fail', text: 'No agent session · the worktrees and the plan stay' } : { state: 'idle', text: 'Not started · pick repos, efforts and QA env' };
    if (isGone(it, d)) return { state: 'fail', text: 'No agent session · the worktrees and the plan stay' };
    if (d.pausing && it.state === 'work') return { state: 'work', text: 'Pausing after this step' };
    if (d.paused && it.state !== 'work') return { state: 'idle', text: 'Paused by you' };
    if (it.state === 'work' && str(a.lastLine)) return { state: 'work', text: str(a.lastLine) };
    return { state: it.state || 'idle', text: str(it.status) };
  }

  // primaryFor picks the header's primary from the ones CREW registers, '' for none: start a
  // workspace never started, sign in and resume after a sign-in exit, resume (or start again) after
  // any other stop, and continue after a pause once the turn ended.
  // A stopped agent the server says Resume cannot continue (S.cantResume: no conversation kept, or
  // its directory gone) starts again instead, as the restart dialog's Start session… does.
  function primaryFor(item, data) {
    const it = item || {}, d = data || {}, a = d.activity || {};
    if (!it.key || it.kind === 'review' || it.kind === 'review-request') return '';
    const resume = S.cantResume(it) ? 'start' : 'resume';
    if (pendingStart(d)) return d.pending === 'exited' || (RAN.has(statusOf(it)) && !neverRan(it)) ? resume : 'start';
    if (a.dead) return S.cantResume(it) ? 'start' : isSignIn(a.exitReason) ? 'signin-resume' : 'resume';
    if (isGone(it, d)) return resume;
    if (neverRan(it) && !!d.loaded && !d.session && RAN.has(statusOf(it))) return 'start';
    if (d.paused && it.state !== 'work') return 'stop-pending';
    return '';
  }

  // RESUME is the one action of a stopped agent, whatever shows it: the same conversation first. A
  // fresh start is second, offered beside it (FRESH) and where no conversation was kept
  // (resumeRefusal: what POST /api/tickets/resume refuses with then).
  const RESUME = { label: 'Resume', consequence: 'Runs claude --resume on the conversation it had, in the agent terminal; the worktrees and the plan stay' };
  const FRESH = { label: 'Start session…', consequence: 'A new conversation: pick the efforts and QA env again; the worktrees and the plan stay' };
  const resumeRefusal = error => /\b(no-session|no-conversation|no-directory)\b/.test(str(error));

  // CONTINUE is what Continue tells a paused agent, only once it sits idle: a pause still pending
  // (the agent works on) is just taken back.
  const CONTINUE = 'Continue from the step you paused.';
  const continuePlan = ({ working = false, session = '' } = {}) => ({ clearHold: true, message: !working && session ? CONTINUE : '' });

  const SESSION_ASKS = new Set(['turn', 'waiting', 'question', 'poll']);
  const isOpen = a => !!a && (a.state == null || a.state === 'open');
  const realAsk = item => list((item || {}).asks).find(a => isOpen(a) && a.source !== 'step' && a.kind !== 'primary') || null;

  // titleOnly tells a workspace's key says nothing its title does not: a no-ticket item's key is a
  // slug made of its title, so the header shows the title alone and keeps the key in its tooltip.
  const titleOnly = (key, title) => /^nt-/.test(str(key)) && !!str(title).trim();

  // chipMotion is how the header's chip moves as it is drawn again: prev and now are {path, state,
  // tone, at (the ask shown, 1 the first)}, stepped the stepper's move (-1 back, 1 next, 0 none). A
  // step slides the label in from the side it came from; another state or tone of the same
  // workspace pops the dot; a first draw, another workspace or the same chip again move nothing.
  function chipMotion(prev, now, stepped = 0) {
    if (!prev || !now || prev.path !== now.path) return { slide: '', pop: false };
    const slide = stepped && prev.at !== now.at ? (stepped < 0 ? 'back' : 'next') : '';
    return { slide, pop: prev.tone !== now.tone || (!slide && prev.state !== now.state) };
  }

  // askAction is the header's own primary for a step no other primary acts on: {id, label,
  // consequence} from the workspace's first ask (answer the agent at its terminal, decide in the
  // plan, review the hand-off, see the round that is stuck, the ask's own act), else its stage page.
  function askAction(item) {
    const it = item || {}, a = realAsk(it), who = it.key || it.name || 'the';
    if (it.kind === 'review' && !(a && SESSION_ASKS.has(a.kind))) return { id: 'prs', label: 'Open the PRs', consequence: 'Shows the PRs under review, with your drafts and their threads' };
    if (!a) return { id: 'handoff', ...S.REVIEW_HANDOFF };
    const choices = list(a.options).length || list(a.questions).length;
    // a question a document raises (a hand-off's, a criterion's) is answered where its options show
    if (SESSION_ASKS.has(a.kind) && choices && (a.ref || /^handoff:/.test(str(a.id)))) return { id: 'needs', label: 'Reply…', consequence: 'Opens the question with its options on Home' };
    const spot = S.askSpot(a, it);
    if (SESSION_ASKS.has(a.kind) || ((a.kind === 'gate' || a.kind === 'decision') && spot === 'compose')) {
      return { id: 'compose', label: S.askLabel(a), consequence: `Opens ${who}'s agent terminal with the keyboard in it, to reply at its prompt` };
    }
    if (a.kind === 'gate' || a.kind === 'decision') return { id: 'plan', label: S.askLabel(a), consequence: 'Opens the plan with its open decisions' };
    if (a.kind === 'handoff' || a.kind === 'review' || a.kind === 'qa') return { id: 'handoff', ...S.REVIEW_HANDOFF };
    if (spot === 'rounds') return { id: 'rounds', label: S.askLabel(a), consequence: 'Opens Rounds at the round that did not reach the agent, to send it again, edit it or cancel it' };
    if (a.act && a.act.label && a.act.id !== 'open') return { id: 'act', label: str(a.act.label), consequence: str(a.title) };
    return { id: 'needs', label: 'Open on Home', consequence: str(a.title) };
  }

  // composerWords are the composer's words (messageLabel's action: Message agent, or Reply while it waits): where the message goes and, when the agent
  // waits on a question, the question it answers, and what its send button does. With no session to take it, a ticket's workspace
  // (start) sends it by starting one, its conversation resumed where it has one (Z6-13); any other workspace has nowhere to send it.
  function composerWords(item, session, ask, { start = false } = {}) {
    const it = item || {}, who = it.key || it.name || '', starts = !session && !ask && start;
    return {
      to: `${ask ? 'Reply to' : 'Message'} ${who ? who + "'s" : 'the'} agent${session ? ` · ${session}` : ''}`,
      question: ask ? str(ask.detail) || str(ask.title) : '',
      placeholder: ask ? 'Your answer, in your words' : 'Tell the agent what to do next',
      consequence: session || ask ? 'goes to the agent as a message; nothing commits or pushes'
        : starts ? 'no agent session runs here: this starts one on the message, its conversation resumed where it has one'
          : 'no agent session runs here: start one from its card first',
      send: starts ? 'Start a session and send' : 'Send',
    };
  }

  // ---- the Agent feed (agentfeed.js), from GET /api/sessions/transcript's messages

  const words = () => { const J = typeof wsjumputil !== 'undefined' ? wsjumputil : require('./wsjumputil.js'); const short = d => (/^\/\S+$/.test(firstLine(d)) ? firstLine(d).split('/').slice(-2).join('/') : d); return t => (str(t && t.name) ? J.toolWords(t.name, short(t.detail)) : firstLine(t && t.detail)); };
  const ASK_TOOLS = new Set(['AskUserQuestion', 'ExitPlanMode']);
  // the asks that are the agent's question to you: what its session waits on, and a decision of its plan
  const QUESTION_ASKS = new Set([...SESSION_ASKS, 'decision', 'gate']);
  const firstLine = v => str(v).split('\n').map(x => x.trim()).find(Boolean) || '';
  const verbOf = ask => S.askLabel(ask, 'Reply…').replace(/…$/, '');

  // feedQuestions are what the agent asks of you, whole, for the feed's pinned top: each open ask of
  // the workspace that is its question (QUESTION_ASKS: a hand-off or a draft to send is no question), as {id, verb (the
  // chip's word: Reply, Decide), text, parts ([{text, options}] for a decision of several questions),
  // ask}. A session's ask says its question in its detail; one that names only its session takes the
  // question the transcript ends on (pending). With no ask yet, a transcript ending on a question is one.
  function feedQuestions(item, pending = '') {
    const asks = list((item || {}).asks).filter(a => isOpen(a) && a.source !== 'step' && QUESTION_ASKS.has(str(a.kind)));
    const out = asks.map(a => {
      const qs = list(a.questions).filter(q => q && str(q.text));
      const parts = qs.map(q => ({ text: str(q.text), options: list(q.options).map(o => str(o && (o.label || o.text || o))).filter(Boolean) }));
      const session = SESSION_ASKS.has(str(a.kind));
      const text = parts.length ? '' : (session ? str(a.detail).trim() || pending || S.askWords(a) : str(a.title) || str(a.detail).trim());
      return { id: str(a.id), verb: verbOf(a), text, parts: parts.length ? parts : [{ text: '', options: list(a.options).map(o => str(o && (o.label || o.text || o))).filter(Boolean) }].filter(p => p.options.length), ask: a };
    });
    if (!out.length && pending) out.push({ id: 'pending', verb: verbOf({ kind: 'question' }), text: pending, parts: [], ask: null });
    return out;
  }

  // feedModel is the Agent feed: {questions (feedQuestions, pinned first), blocks, oldest first}. A
  // block is the agent's own words ({kind: 'text', text}, whole), your prompt ({kind: 'you'}), a note
  // ({kind: 'note'}), a question it asked ({kind: 'asked', text}), how it ended ({kind: 'exit'}) or a
  // run of tool calls folded into one line: {kind: 'run', id, n, label ("6 steps"), last (the last step
  // in wsjumputil.toolWords' words: "Ran go test ./..."), summary (the two), steps ([{words, name,
  // detail}], the raw call for the opened run), live, open}. Calls in a row are one run, across
  // messages, until the agent says something. The last run of a working agent is live and open.
  function feedModel(messages, activity, { item = null, max = 60 } = {}) {
    const W = words(), blocks = [];
    let run = null, pending = '';
    const close = () => { run = null; };
    const step = (t, at, i) => {
      if (!run) blocks.push(run = { kind: 'run', id: `${at || blocks.length}#${i}`, n: 0, label: '', last: '', summary: '', steps: [], live: false, open: false });
      run.steps.push({ words: W(t), name: str(t.name), detail: str(t.detail) });
      run.n++;
    };
    for (const m of list(messages)) {
      if (!m) continue;
      pending = '';
      if (m.role === 'assistant') {
        const text = str(m.text).trim();
        if (text) { close(); blocks.push({ kind: 'text', text }); }
        if (m.toolsMore > 0) { step({ name: '', detail: `${m.toolsMore} earlier ${m.toolsMore === 1 ? 'call' : 'calls'} not kept` }, m.at, -1); run.n += m.toolsMore - 1; }
        list(m.tools).forEach((t, i) => {
          if (!ASK_TOOLS.has(str(t.name))) { step(t, m.at, i); return; }
          close();
          pending = firstLine(t.detail) || W(t).replace(/^Asked: /, '');
          blocks.push({ kind: 'asked', text: pending });
        });
      } else if (m.role === 'user' && firstLine(m.text)) { close(); blocks.push({ kind: 'you', text: firstLine(m.text) }); }
      else if (m.role === 'note' && firstLine(m.text)) { close(); blocks.push({ kind: 'note', text: firstLine(m.text) }); }
    }
    for (const b of blocks) if (b.kind === 'run') { b.label = plural(b.n, 'step'); b.last = b.steps[b.steps.length - 1].words; b.summary = `${b.label} · ${b.last}`; }
    const a = activity || {}, last = blocks[blocks.length - 1];
    if (a.dead) blocks.push({ kind: 'exit', text: `The agent's session ended${a.exitCode == null ? '' : ` (exit ${a.exitCode})`}${a.exitReason ? `: ${a.exitReason}` : ''}` });
    else if (a.working && last && last.kind === 'run') last.live = last.open = true;
    const questions = a.dead ? [] : feedQuestions(item, pending);
    // a question pinned at the top is not said again as the feed's last line
    const tail = blocks[blocks.length - 1];
    if (questions.length && tail && tail.kind === 'asked') blocks.pop();
    return { questions, blocks: blocks.slice(-max) };
  }

  // startConsequence says what Start does: the space, its worktrees on the branch, the sandbox and
  // the agent, and that nothing is pushed; for a workspace that exists, that it is kept.
  function startConsequence({ key = '', spaces = '', repos = [], branch = '', qaEnv = '', stopAfter = '', exists = false } = {}) {
    const n = list(repos).length;
    const where = spaces ? `${spaces.replace(/\/$/, '')}/${key}` : key;
    // a workspace that stands is kept as it is: only the agent is new
    if (exists) return `Start begins a new conversation in ${where}: ${n ? `its ${plural(n, 'worktree')}` : 'its worktrees'} and the plan stay${stopAfter === 'research' ? '; the agent stops after research' : ''}. Nothing is pushed.`;
    const trees = n ? `${plural(n, 'worktree')}${branch ? ` on branch ${branch}` : ''}` : 'the worktrees research picks';
    const sandbox = qaEnv === 'sandbox' ? ', a sandbox' : '';
    const agent = stopAfter === 'research' ? ' and the agent, which stops after research' : ' and the agent';
    return `Start creates ${where}: ${trees}${sandbox}${agent}. Nothing is pushed.`;
  }

  // qaEnvChoices are the QA envs a start offers, only those that exist: the own sandbox when the
  // profile has one, the shared dev env (by its profile name) when there is one.
  function qaEnvChoices({ sandbox = false, devEnv = '' } = {}) {
    const out = [];
    if (sandbox) out.push({ id: 'sandbox', label: 'Its own sandbox' });
    if (devEnv) out.push({ id: 'dev', label: `The shared ${devEnv} (queued)` });
    return out;
  }

  // sessionWord is the agent menu's and the Agent pane's word for the session, the workspace's step
  // said of the agent: working, waiting on you, paused, stopped or idle.
  function sessionWord(item, activity) {
    const it = item || {}, a = activity || {}, step = it.step || {};
    if (a.dead || step.tone === 'fail') return 'stopped';
    if (it.agentWorking || step.tone === 'work' || it.state === 'work') return 'working';
    if (step.word === 'Paused') return 'paused';
    if (step.actor === 'you' || ['you', 'waitYou'].includes(it.state)) return 'waiting on you';
    return 'idle';
  }

  // ---- the agent menu

  // MODELS are the model names a session can launch with ('' is the agent's own default);
  // PERMISSIONS its permission modes, each with what it lets the agent do. Default is sent by name:
  // a restart that names no mode takes Settings' (ticket_defaults.permission_mode, else Auto).
  const MODELS = [['', 'Default'], ['fable', 'Fable'], ['opus', 'Opus'], ['sonnet', 'Sonnet'], ['haiku', 'Haiku'], ['opusplan', 'Opusplan']];
  const PERMISSIONS = [
    ['default', 'Default', 'asks before each edit and command'],
    ['acceptEdits', 'Accept edits', 'edits files without asking; asks before commands'],
    ['plan', 'Plan only', 'reads and plans; changes nothing'],
    ['auto', 'Auto', 'edits, builds and tests without asking; asks before anything leaves your machine'],
    ['bypassPermissions', 'Bypass', 'never asks: only for a sandbox'],
  ];
  const nameIn = (choices, v) => { const c = choices.find(x => x[0] === str(v)); return c ? c[1] : str(v); };

  // launchChoices are a launch option's submenu rows: the note that a choice restarts claude, then
  // each choice, the session's own marked, one the list does not know kept as it is.
  function launchChoices(kind, choices, current, session) {
    // a session launched with no --permission-mode ran claude's Default
    const known = current != null, cur = kind === 'permissions' ? str(current) || 'default' : str(current);
    const all = !known || choices.some(c => c[0] === cur) ? choices : [...choices, [cur, cur, '']];
    return [
      { id: `agent.${kind}.note`, label: 'Applies on restart', tip: `A choice restarts ${session} on the same conversation`, disabled: true },
      ...all.map(([v, label, what]) => ({
        id: `agent.${kind}.${v || 'default'}`, label, check: known && v === cur, act: kind, value: v,
        ...(kind === 'permissions' && what ? { desc: what } : {}),
        tip: known && v === cur ? `${session} runs with this now` : `Restart ${session} with ${kind === 'model' ? `the ${label} model` : `${label}: ${what}`}`.replace(/: $/, ''),
      })),
    ];
  }

  // MESSAGE is the one name of writing to the agent, wherever it shows (the header button's tooltip,
  // the menu's first row, the composer's head): "Reply…" while the agent waits on you, else
  // "Message agent…".
  const messageLabel = waits => (waits ? 'Reply…' : 'Message agent…');
  // REPLY_TERMINAL is the menu's first row while the agent waits at its own prompt: the terminal, not a box
  const REPLY_TERMINAL = 'Reply in terminal';
  const SESSION_TONE = { working: 'work', 'waiting on you': 'you', paused: 'idle', stopped: 'fail', idle: 'idle' };

  // agentMenu is the agent menu of a workspace, top to bottom: every item has a stable id (the saved
  // order keys on it), a label, at most a few words under it (desc) and its full consequence as the
  // row's tooltip (tip). act names what the header runs; dot is the session's state as a tone
  // (work, you, idle, fail) drawn as a dot on the row, said in words by dotLabel. st: {session,
  // sessionLabel, live, dead, working, waits, sessionWord, launch ('known', 'unknown' while it is
  // asked, 'fixed' when the session cannot restart with others: then Model and Permissions are left
  // out), model, permissionMode, selection (lines selected in the editor, 0 for none), conversations
  // [{id, title}], codex {found, known}}.
  // off is a menu row that cannot act now: disabled, why as its second line and its tooltip
  const off = (id, label, why, more = {}) => ({ id, label, disabled: true, desc: why, tip: why, ...more });

  function agentMenu(st) {
    const s = st || {}, out = [], session = str(s.session), label = str(s.sessionLabel) || session || 'the agent';
    const known = s.launch !== 'unknown', model = known ? str(s.model) : null, mode = known ? (str(s.permissionMode) || 'default') : null;
    // waiting at its own prompt, the answer is typed there: one row shows the terminal, no box docks over it
    const atPrompt = !!(s.waits && s.live);
    out.push(atPrompt
      ? { id: 'agent.message', label: REPLY_TERMINAL, act: 'reply', dot: 'you', dotLabel: 'waiting on you', tip: `Shows ${label}'s terminal with the keyboard at its prompt; answer it there` }
      : s.live ? { id: 'agent.message', label: messageLabel(false), act: 'message', tip: `Opens a box above its terminal; ⌘↵ sends your words to ${label}` }
        : off('agent.message', messageLabel(false), 'No agent runs here', { act: 'message', tip: 'No agent runs here: start or resume one first' }));
    out.push(s.selection > 0
      ? { id: 'agent.selection', label: 'Send selection', key: 'Mod+Alt+K', act: 'selection', tip: `Pastes the ${plural(s.selection, 'selected line')} into the agent's prompt, with the file and line numbers` }
      : off('agent.selection', 'Send selection', 'Select lines in the editor first', { key: 'Mod+Alt+K' }));
    out.push({ id: 'agent.attach', label: 'Attach file or capture…', act: 'attach', tip: 'Picks a file or screenshot to send with your next message' });
    // a row that cannot act now is drawn disabled, why it cannot its second line (w127c); waiting at its
    // prompt, the first row already shows the terminal, and a launch fixed with the session leaves Model
    // and Permissions out (they cannot apply)
    const word = str(s.sessionWord), noSession = 'No agent session in this workspace';
    if (!atPrompt) out.push('sep', session
      ? { id: 'agent.terminal', label: 'Open its terminal', dot: SESSION_TONE[word] || '', dotLabel: word, act: 'terminal', tip: `Shows the agent's terminal, for pickers and permission prompts${word ? `: ${label} is ${word}` : ''}` }
      : off('agent.terminal', 'Open its terminal', noSession));
    out.push(...(atPrompt ? ['sep'] : []), session && s.working
      ? { id: 'agent.stop', label: 'Stop now', key: 'Escape Escape', act: 'stop', tip: 'Interrupts it mid-step; the conversation stays' }
      : off('agent.stop', 'Stop now', 'Not running', { key: 'Escape Escape', tip: session ? "The agent isn't working: nothing to stop" : noSession }));
    if (s.launch !== 'fixed') out.push('sep', ...(session ? [
      { id: 'agent.model', label: 'Model', hint: known ? nameIn(MODELS, model) : '', tip: 'Pick the model; restarts the agent on the same conversation', submenu: launchChoices('model', MODELS, model, label) },
      { id: 'agent.permissions', label: 'Permissions', hint: known ? nameIn(PERMISSIONS, mode) : '', tip: 'Pick what it may do without asking; restarts the agent', submenu: launchChoices('permissions', PERMISSIONS, mode, label) },
    ] : [off('agent.model', 'Model', 'No agent session to restart'), off('agent.permissions', 'Permissions', 'No agent session to restart')]));
    const convs = list(s.conversations);
    out.push('sep', { id: 'agent.sidechat', label: 'Side chat', hint: convs.length ? String(convs.length) : '', tip: 'Ask about this workspace without interrupting the agent', submenu: [
      { id: 'agent.sidechat.ask', label: 'Ask a question', act: 'ask', desc: 'read-only', tip: 'A read-only chat about the code: it cannot change files' },
      { id: 'agent.sidechat.new', label: 'New conversation', act: 'newchat', desc: 'can propose changes', tip: 'A new chat in the Agent pane that can propose changes' },
      ...(convs.length ? ['sep'] : []),
      ...convs.map(c => ({ id: `agent.sidechat.c.${c.id}`, label: str(c.title) || 'Chat', act: 'conversation', value: c.id, tip: 'Opens this conversation in the Agent pane' })),
    ] });
    const codex = s.codex || {};
    out.push(codex.found
      ? { id: 'agent.codex', label: 'Review this diff with Codex', act: 'codex', tip: 'Starts a Codex chat that reviews this workspace\'s changes' }
      : { id: 'agent.codex', label: 'Set up Codex…', act: 'codex-setup', tip: 'Not installed: opens Settings › Agents to install and configure it' });
    return out;
  }

  // flatMenu lists a menu's items with those of its submenus, for a search by id.
  const flatMenu = items => list(items).flatMap(m => (m && m !== 'sep' ? [m, ...flatMenu(m.submenu)] : []));

  const isSessionAsk = ask => !!ask && SESSION_ASKS.has(str(ask.kind));

  return { isSessionAsk, PERSONA, persona, isSignIn, isGone, neverRan, RESUME, FRESH, resumeRefusal, stageNotes, nextFor, statusLine, primaryFor, CONTINUE, continuePlan, askAction, composerWords, realAsk, titleOnly, chipMotion, feedQuestions, feedModel, startConsequence, qaEnvChoices, sessionWord, messageLabel, REPLY_TERMINAL, MODELS, PERMISSIONS, launchChoices, agentMenu, flatMenu };
})();

if (typeof module !== 'undefined') module.exports = crewutil;
