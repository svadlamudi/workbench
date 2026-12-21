'use strict';
// wsjumputil.js (NAV): pure helpers of ⌘J (wsjump.js): which inventory items match the words typed,
// in which group, with the matched words marked; the counts over the whole inventory; who acts next;
// the target ⌥⏎ runs; the "also found" line. No DOM, so node tests load it; the browser sees it as the
// global wsjumputil.

const wsjumputil = (() => {
  const list = v => (Array.isArray(v) ? v : []);
  const str = v => (v == null ? '' : String(v));
  const esc = s => str(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const words = q => str(q).toLowerCase().split(/\s+/).filter(Boolean);

  const KIND_SECTIONS = { ticket: 'Tickets', nt: 'No ticket', stack: 'Stacks', review: 'Reviews', 'review-request': 'Reviews', task: 'Scratch', project: 'Folders' };
  const HIDDEN = 'Hidden';

  const hayOf = it => [it.key, it.name, it.title, it.group && it.group.name, it.status].map(str).join('\n').toLowerCase();

  function matches(item, q) {
    const ws = words(q);
    if (!ws.length) return true;
    const hay = hayOf(item || {});
    return ws.every(w => hay.includes(w));
  }

  function score(item, q) {
    const key = str(item.key || item.name).toLowerCase(), title = str(item.title).toLowerCase();
    return words(q).reduce((n, w) => n + (key.startsWith(w) ? 4 : key.includes(w) ? 3 : title.includes(w) ? 2 : 1), 0);
  }

  function highlight(text, q) {
    const s = str(text), lower = s.toLowerCase();
    const marks = new Array(s.length).fill(false);
    for (const w of words(q)) for (let i = lower.indexOf(w); i >= 0; i = lower.indexOf(w, i + w.length)) marks.fill(true, i, i + w.length);
    let out = '', open = false;
    for (let i = 0; i < s.length; i++) {
      if (marks[i] !== open) { out += open ? '</mark>' : '<mark>'; open = marks[i]; }
      out += esc(s[i]);
    }
    return open ? out + '</mark>' : out;
  }

  const sectionOf = it => (it.group && it.group.id ? { id: 'g:' + it.group.id, name: str(it.group.name) } : { id: 'k:' + str(it.kind), name: KIND_SECTIONS[it.kind] || 'Other' });

  // the words of the Parked and Quiet sections are steputil's (STATE_TABLE), read when used: steputil
  // loads after this file in the page
  const LOOSE = 'Not in a workspace', parkedWord = () => SU().bucketWord('parked'), quietWord = () => SU().bucketWord('quiet');
  const askRef = a => 'ask:' + str(a.id);

  // results are ⌘J's rows for the words typed: the inventory's items in sections, then Parked,
  // Hidden, and the asks of no workspace (loose), which open on the Board. railGroups ([{id, name,
  // paths}], the rail's groups in its order) sections and orders them as the rail and the Tree do;
  // without it they go by group of yours, then by kind. With words, the best matches lead each
  // section. {sections: [{id, name, items, asks}], flat (the paths, an ask as 'ask:<id>'), n, total}.
  function results(items, q, { groupOrder = [], railGroups = null, loose = [] } = {}) {
    const all = list(items).filter(it => it && it.path && !it.archived);
    const hit = all.filter(it => matches(it, q));
    const rank = new Map(list(groupOrder).map((id, i) => ['g:' + id, i]));
    const railOf = new Map(), railPos = new Map();
    list(railGroups).forEach((g, gi) => { railPos.set('r:' + g.id, gi); list(g.paths).forEach((p, pi) => railOf.set(p, { id: 'r:' + g.id, name: str(g.name), at: pi })); });
    const scored = words(q).length ? hit.map((it, i) => ({ it, i, s: score(it, q) })).sort((a, b) => b.s - a.s || a.i - b.i).map(r => r.it)
      : railOf.size ? [...hit].sort((a, b) => (railOf.has(a.path) ? railOf.get(a.path).at : 1e6) - (railOf.has(b.path) ? railOf.get(b.path).at : 1e6)) : hit;
    const sections = [];
    const at = new Map();
    const secOf = it => (SU().isQuiet(it) ? { id: 'quiet', name: quietWord() } : SU().isParked(it) ? { id: 'parked', name: parkedWord() } : railOf.get(it.path) || sectionOf(it));
    for (const it of scored.filter(x => !x.hidden)) {
      const s = secOf(it);
      if (!at.has(s.id)) { at.set(s.id, { id: s.id, name: s.name, items: [], asks: [] }); sections.push(at.get(s.id)); }
      at.get(s.id).items.push(it);
    }
    const pos = s => (s.id === 'parked' ? 3000 : s.id === 'quiet' ? 3001 : railPos.has(s.id) ? railPos.get(s.id) : rank.has(s.id) ? rank.get(s.id) : s.id.startsWith('g:') ? 1000 : 2000);
    sections.sort((a, b) => pos(a) - pos(b));
    const hidden = scored.filter(x => x.hidden);
    if (hidden.length) sections.push({ id: 'hidden', name: HIDDEN, items: hidden, asks: [] });
    const asks = list(loose).filter(a => a && isOpenAsk(a) && !a.workspace && matches({ key: a.key, title: a.title, name: a.askedBy, status: a.detail }, q));
    if (asks.length) sections.push({ id: 'loose', name: LOOSE, items: [], asks });
    return { sections, flat: sections.flatMap(s => [...s.items.map(i => i.path), ...s.asks.map(askRef)]), n: hit.length, total: all.length, asks: asks.length };
  }

  // emptyState says what ⌘J shows when nothing is listed: 'none' with no workspace at all and no
  // ask outside one, whatever is typed (it offers the New menu's rows instead), 'nomatch' when the
  // words typed match none, '' when there is a list.
  const NO_MATCH = 'Nothing matches. Esc clears the words.';
  function emptyState(total, looseAsks, q = '') {
    if (!total && !looseAsks) return { kind: 'none', title: 'No workspaces yet', hint: '' };
    if (words(q).length) return { kind: 'nomatch', title: 'No workspace matches', hint: NO_MATCH };
    return { kind: '', title: '', hint: '' };
  }

  // countLine counts the workspaces listed: all of them, or how many of them match the words typed.
  const countLine = (n, total, q = '') => (words(q).length ? `${n} of ${total} workspace${total === 1 ? '' : 's'} match` : `${total} workspace${total === 1 ? '' : 's'}`);

  const ACTORS = { you: 'You', agent: 'Agent', others: 'Waiting', stopped: 'Stopped', none: '' };

  function whoActs(item) {
    const it = item || {}, next = it.next || {};
    const actor = it.askCount > 0 ? 'you' : ACTORS[next.actor] != null ? next.actor : 'none';
    return { actor, label: ACTORS[actor] };
  }

  // nextLine is who acts next in a row's words: blocked on you reads "Blocked: … (yours)", else the
  // item's next; null when nothing is next.
  function nextLine(item) {
    const it = item || {}, next = it.next || {};
    if (it.state === 'waitYou') return { actor: 'you', text: `Blocked: ${str(it.status) || 'on you'} (yours)` };
    return str(next.text) ? { actor: str(next.actor) || 'none', text: str(next.text) } : null;
  }

  // ---- the step: one word, who acts, how many, in what tone (the STEP CONTRACT)

  const YOU_WORDS = {
    turn: 'Reply', comment: 'Reply', 'round-error': 'Reply', waiting: 'Answer', question: 'Answer', poll: 'Answer',
    decision: 'Decide', gate: 'Decide', blocked: 'Decide', review: 'Review', handoff: 'Review', 'review-request': 'Review', qa: 'Review',
    drafts: 'Review', inbox: 'Review', primary: 'Review', signin: 'Sign in', devenv: 'Queue', 'devenv-turn': 'Queue',
  };
  const TONES = ['you', 'work', 'wait', 'idle', 'done', 'fail'];
  const isOpenAsk = a => !!a && (a.state == null || a.state === 'open');

  // stepGuess is an item's step while the inventory gave it none (item.step, steputil.stepOf).
  function stepGuess(item) {
    const it = item || {}, open = list(it.asks).filter(isOpenAsk), nextText = str(it.next && it.next.text);
    const make = (word, actor, tone, count = 0) => ({ word, actor, count, tone, next: nextText, primary: '' });
    const word = id => SU().bucketWord(id);
    if (it.state === 'fail') return make(word('stopped'), 'none', 'fail');
    if (open.length) return make(YOU_WORDS[open[0].kind] || 'Reply', 'you', 'you', open.length);
    if (it.state === 'you' || it.state === 'waitYou') return make(it.kind === 'review' || it.kind === 'review-request' ? 'Review' : 'Reply', 'you', 'you', +it.askCount || 0);
    if (it.state === 'work') return make(word('working'), 'agent', 'work');
    if (it.state === 'wait') return make(word('waiting'), 'others', 'wait');
    if (it.state === 'done') return make(word('done'), 'none', 'done');
    if ((it.kind === 'review' || it.kind === 'review-request') && !it.parked) return make('Watching', 'others', 'idle');
    return make(word('idle'), 'none', 'idle');
  }

  // stateWord is a workspace's state in one word with its count, the one every surface words it by:
  // the Tree, the header, ⌘J, the rail, Home and the Board. It is the inventory's step (item.step),
  // else a guess. Where it waits on your decisions it counts their questions, as the header's chip
  // does ("2 decisions" is Decide 2, not the one ask that holds them); where the ask it leads with
  // is an agent's turn that ended (a turn or a waiting prompt), it says Your turn, as the header's
  // chip does, with the asks open.
  function stateWord(item) {
    return endedTurn(stepWord(item), item);
  }
  const stepOf = stateWord;
  function stepWord(item) {
    const s = item && item.step;
    if (s && typeof s.word === 'string') {
      return decisions({ word: s.word, actor: str(s.actor) || 'none', count: Math.max(0, +s.count || 0), tone: TONES.includes(s.tone) ? s.tone : 'idle', next: str(s.next), primary: str(s.primary) }, item);
    }
    return stepGuess(item);
  }
  const DECISION_KINDS = new Set(['decision', 'gate']);
  const TURN_KINDS = new Set(['turn', 'waiting']);
  const TURN_WORD = 'Your turn';
  function endedTurn(st, item) {
    if (st.tone !== 'you') return st;
    const asks = list((item || {}).asks).filter(a => isOpenAsk(a) && a.source !== 'step' && a.kind !== 'primary');
    return asks.length && TURN_KINDS.has(str(asks[0].kind)) ? { ...st, word: TURN_WORD, count: asks.length } : st;
  }
  function decisions(st, item) {
    if (st.word !== 'Decide' || st.tone !== 'you') return st;
    const n = list((item || {}).asks).filter(a => a && DECISION_KINDS.has(str(a.kind)) && isOpenAsk(a)).reduce((sum, a) => sum + Math.max(1, list(a.questions).length), 0);
    return n ? { ...st, count: n } : st;
  }

  // restStep is a step as a row, a tile or a card words it: a parked or quiet one says how long it
  // has rested ("Quiet · 9d", chiputil.age), as the rail's peek, the header's chip and ⌘J do.
  const CU = () => (typeof chiputil !== 'undefined' ? chiputil : require('./chiputil.js'));
  function restStep(st, item) {
    const age = st && (st.word === parkedWord() || st.word === quietWord()) ? CU().age((item || {}).since) : '';
    return age ? { ...st, word: `${st.word} · ${age}`, wide: true } : st;
  }

  // stepHTML is the step as the rows show it: an orange pill with the count where you act ("Decide
  // 2"), else the word in its tone; nothing for Idle.
  function stepHTML(st) {
    const s = st || {};
    if (s.tone === 'you') return `<span class="step-pill">${esc(s.word)}${s.count > 0 ? ` <b>${s.count > 99 ? '99+' : s.count}</b>` : ''}</span>`;
    if (!s.word || s.word === 'Idle') return '';
    return `<span class="step-word" data-tone="${esc(s.tone)}">${esc(s.word)}</span>`;
  }

  // stepPill is the step as the lists of the hover cards show it (the rail's peek, the group card,
  // the workspace card): always a pill, the Tree's own .step-pill tinted by its tone, so the rows'
  // statuses stand in one right-hand column: orange where you act (with the count), blue working,
  // grey watching or idle, green done, yellow blocked, red failed.
  function stepPill(st) {
    const s = st || {}, tone = TONES.includes(s.tone) ? s.tone : 'idle';
    return `<span class="step-pill" data-tone="${tone}">${esc(s.word || 'Idle')}${tone === 'you' && s.count > 0 ? ` <b>${s.count > 99 ? '99+' : s.count}</b>` : ''}</span>`;
  }

  // stepTip is the full sentence behind a step word, for a tooltip.
  const stepTip = st => { const s = st || {}; return str(s.next) || (s.word === 'Idle' ? 'Idle' : str(s.word)); };

  // byStep orders rows by state, in the one bucket order (steputil.BUCKETS): what needs you, the
  // stopped, the working, the waiting, the idle, the parked.
  function byStep(items) {
    const S = typeof steputil !== 'undefined' ? steputil : require('./steputil.js'), order = S.BUCKETS.map(b => b[0]);
    return list(items).map((it, i) => ({ it, i, r: order.indexOf(S.bucketOf(it)) })).sort((a, b) => a.r - b.r || a.i - b.i).map(x => x.it);
  }

  // ---- the hover card's model (railpreview.js)

  const at = v => { const t = typeof v === 'number' ? v : Date.parse(str(v)); return Number.isFinite(t) ? t : 0; };
  const firstLine = v => str(v).split('\n').map(x => x.trim()).find(Boolean) || '';
  const clipText = (v, n = 90) => { const t = firstLine(v); return t.length > n ? t.slice(0, n - 1).trimEnd() + '…' : t; };
  const baseName = p => str(p).split('/').filter(Boolean).slice(-2).join('/');

  // agoWord is how long ago a time was, in a word: now, 5m, 3h, 2d, 4w; '' for no time.
  function agoWord(ms, now) {
    if (!ms) return '';
    const sec = Math.max(0, (now - ms) / 1000);
    if (sec < 60) return 'now';
    if (sec < 3600) return Math.floor(sec / 60) + 'm';
    if (sec < 86400) return Math.floor(sec / 3600) + 'h';
    if (sec < 86400 * 14) return Math.floor(sec / 86400) + 'd';
    return Math.floor(sec / (86400 * 7)) + 'w';
  }

  // TOOL_WORDS word a tool call by what it did, never by the tool's name: [verb, whether its detail follows].
  const TOOL_WORDS = {
    AskUserQuestion: ['Asked', true], Bash: ['Ran', true], BashOutput: ['Read the output of a command', false], Read: ['Read', true], Edit: ['Edited', true], MultiEdit: ['Edited', true],
    Write: ['Wrote', true], NotebookEdit: ['Edited', true], Grep: ['Searched for', true], Glob: ['Looked for', true], WebFetch: ['Read', true], WebSearch: ['Searched the web for', true],
    Task: ['Started a helper', false], Agent: ['Started a helper', false], TodoWrite: ['Updated its to-do list', false], Skill: ['Followed a skill', false], ExitPlanMode: ['Finished its plan', false],
  };

  // toolWords say what a tool call did in plain words ("Ran make test", "Asked: Which cursor?"); a
  // tool it does not know is "Used a tool".
  function toolWords(name, detail = '') {
    const w = TOOL_WORDS[str(name)], d = firstLine(detail);
    if (!w) return /^mcp__/.test(str(name)) ? 'Used a connected tool' : 'Used a tool';
    return !w[1] || !d ? w[0] : w[0] === 'Asked' ? `Asked: ${d}` : `${w[0]} ${d}`;
  }

  // youWords say what you typed: a slash command by what it started ("/ticket:ticket KEY" is "You
  // started the ticket"), anything else as said.
  function youWords(text) {
    const t = firstLine(text), cmd = /^\/([\w-]+:)?([\w-]+)/.exec(t);
    if (!cmd) return `You: ${t}`;
    const name = cmd[2].replace(/-/g, ' ');
    return name === 'ticket' ? 'You started the ticket' : `You ran ${name}`;
  }

  // activityWords word one transcript message ({role, text, tools: [{name, detail}]}) as a line of
  // Recent, '' for one with nothing to say. Tool names never show.
  // marksOff takes a line's Markdown marks off, as a line of Recent is plain text: "**NOT YET**" is
  // "NOT YET", "## Plan" is "Plan", "`go test`" is "go test".
  const marksOff = t => str(t).replace(/^#{1,6}\s+/, '').replace(/^(?:[-*+]|\d+[.)])\s+/, '').replace(/\*\*(?=\S)(.+?)\*\*|__(?=\S)(.+?)__/g, (_, a, b) => a || b).replace(/`([^`]*)`/g, '$1');
  function activityWords(m) {
    const tools = list(m && m.tools), last = tools[tools.length - 1], said = marksOff(firstLine(m && m.text));
    if (!m) return '';
    if (m.role === 'user') return said ? clipText(youWords(said)) : '';
    if (m.role === 'note') return clipText(said);
    if (m.role !== 'assistant') return '';
    if (said) return clipText(said.replace(/^([A-Z][A-Za-z]+)(?=\s)/, w => (TOOL_WORDS[w] ? toolWords(w).replace(/:$/, '') : w)));
    return last ? clipText(toolWords(last.name, last.detail)) + (tools.length > 1 ? ` · ${tools.length - 1} more` : '') : '';
  }

  // recentActivity is the last few things that happened in a workspace, newest first, [{ago, text}]:
  // what was asked of you, what the agent's session said and did (GET /api/sessions/transcript's
  // messages), and what the ledger dated (the round sent, the checks, the start). asked: false leaves
  // the open asks out, for a card that already lists them; at: true keeps each event's time.
  function recentActivity(item, messages, { now = Date.now(), max = 3, asked = true, at: withAt = false } = {}) {
    const it = item || {}, review = isReviewItem(it), t = review ? {} : it.ticket || {}, events = [];
    const add = (when, text) => { const ms = at(when); if (ms && text) events.push({ at: ms, text }); };
    // a review space's activity is its own: the ticket its key names is the author's work
    if (review && it.mark) { add(it.mark.created, 'Review space made'); add(it.mark.reviewerAt, 'First pass started'); }
    const hideAsked = !asked && list(it.asks).some(isOpenAsk);
    if (asked) for (const a of list(it.asks).filter(isOpenAsk)) add(a.since, `Asked: ${clipText(a.title)}`);
    for (const m of list(messages)) {
      if (!m || !m.at) continue;
      const text = activityWords(m);
      if (text && !(hideAsked && /^Asked\b/.test(text))) add(m.at, text);
    }
    const rounds = t.review || {}, hook = t.hook || {};
    // a round still on the queue has not reached the agent: say queued, as Rounds and the Board do
    if (rounds.submitted) add(rounds.submitted, `Round ${sentRound(rounds)} ${list(rounds.queued).map(Number).includes(sentRound(rounds)) ? 'queued for' : 'sent to'} the agent`);
    add(hook.passedAt, 'Checks passed');
    add(hook.blockedAt, 'Checks blocked the hand-off');
    add(t.completed, 'Completed');
    if (!events.length) add(t.lastActivity || it.since, review && it.kind === 'review-request' ? 'Review asked' : 'Last active');
    if (t.started) add(/T/.test(str(t.started)) ? t.started : `${t.started}T00:00:00`, 'Started');
    const seen = new Set();
    return events.sort((a, b) => b.at - a.at).filter(e => !seen.has(e.text) && !!seen.add(e.text)).slice(0, max).map(e => ({ ago: agoWord(e.at, now), ...(withAt ? { at: e.at } : {}), text: e.text }));
  }

  const isReviewItem = it => !!it && (it.kind === 'review' || it.kind === 'review-request');
  // sentRound is the last round sent: the summary's round is the one a send makes next.
  const sentRound = r => { const queued = list(r.queued).map(Number); return Math.max(1, +r.sent || (+r.round || 1) - 1, ...queued); };
  const ANSWERABLE = new Set(['turn', 'waiting', 'question', 'poll', 'decision', 'gate']);
  // askLabel is steputil's: one label per action, whatever shows it
  const askLabel = ask => (typeof steputil !== 'undefined' ? steputil : require('./steputil.js')).askLabel(ask, 'Answer…');

  // reviewMeta is a review's facts in place of a builder's branch and PR: the PRs under review, your
  // review of them (or its stage) and their CI.
  const REVIEW_STATE = { APPROVED: 'Approved', CHANGES_REQUESTED: 'Changes requested', COMMENTED: 'Reviewed' };
  const STAGE_WORDS = { request: 'Not started', first: 'First pass', yours: 'Your pass', publish: 'Published', rereview: 'Re-review', approve: 'Approved' };
  function reviewMeta(it) {
    const own = list(it.review && it.review.prs), prs = (own.length ? own : list((it.kind === 'review-request' ? it.card : it.mark) && (it.kind === 'review-request' ? it.card : it.mark).prs)).filter(p => p && p.url);
    const ref = p => `${str(p.repo).split('/').pop() || '?'}#${p.number || (str(p.url).match(/\/pull\/(\d+)/) || [])[1] || '?'}`;
    const cis = prs.map(p => str(p.ci)), stage = str((it.review && it.review.cur) || it.reviewStage) || (it.kind === 'review-request' ? 'request' : '');
    const states = [...new Set(prs.map(p => REVIEW_STATE[str(p.myReview)]).filter(Boolean))];
    const ci = cis.includes('fail') ? CI_WORDS.red : cis.includes('pending') ? CI_WORDS.running : cis.length && cis.every(c => c === 'pass') ? CI_WORDS.green : { text: 'CI —', tone: 'none' };
    return {
      review: true, branch: prs.length > 2 ? `${prs.length} PRs` : prs.map(ref).join(' · '),
      pr: { text: STAGE_WORDS[stage] || (states.length === 1 ? states[0] : 'Review'), none: !prs.length }, ci,
    };
  }

  const CI_WORDS = { green: { text: 'CI passing', tone: 'ok' }, red: { text: 'CI failing', tone: 'bad' }, running: { text: 'CI running', tone: 'run' } };

  // previewOf is what a workspace's hover card shows, each cell there whatever the workspace lacks
  // (a dashed "none" chip then), so cards line up: {key, title, chip (its epic or group), live ({tone,
  // label, text, who, answer}), stage ({segs, label, at, of}), asks, activity ([{ago, text}]), meta
  // ({branch, pr: {text, none}, ci: {text, tone}}), when}. extra: {now, messages (its session's),
  // writing (the file its agent writes), agent, pr (dashutil.prSummary of its ticket), chip}.
  function previewOf(item, { now = Date.now(), messages = [], writing = '', agent = '', pr = null, chip = '' } = {}) {
    const it = item || {}, st = stepOf(it), open = list(it.asks).filter(isOpenAsk), t = it.ticket || {};
    const steps = list(it.stage && it.stage.steps), cur = steps.findIndex(x => x.cur), done = steps.length && steps.every(x => x.done);
    const live = { tone: st.tone, label: st.word, text: '', who: '', answer: false };
    // the head line is the step's own sentence, as the header's Next says it; Answer only for an ask you can answer here
    if (st.tone === 'you') { live.label = `${st.word}:`; live.text = clipText(st.next.replace(/^You:\s*/i, '') || (open.length ? open[0].title : '')); const ask = open.find(a => a.source !== 'primary' && a.source !== 'step' && ANSWERABLE.has(a.kind)); live.answer = !!ask; if (ask) live.answerLabel = askLabel(ask); }
    else if (st.tone === 'work') { live.label = writing ? 'Writing' : st.word; live.text = writing ? baseName(writing) : clipText(str(it.status)); live.who = str(agent); }
    else if (st.tone === 'wait') { live.label = `${st.word}:`; live.text = clipText(st.next.replace(/^(Waiting|Blocked):\s*/i, '') || str(it.status) || 'on others'); }
    else if (st.tone === 'fail') live.text = clipText(str(it.status) || st.next);
    else if (st.tone === 'done') live.text = clipText(st.next.replace(/^Done\b[:\s]*/i, ''));
    else live.text = clipText(str(it.status) || 'No session');
    const branches = isReviewItem(it) ? [] : [...new Set(list(t.repos).map(r => r && str(r.branch)).filter(Boolean))];
    const prs = pr && pr.count ? pr.prs : [];
    const prText = !prs.length ? 'No PR yet' : prs.length === 1 ? `#${prs[0].number || '?'}${pr.state ? ' ' + pr.state : ''}` : `${prs.length} PRs${pr.state ? ' ' + pr.state : ''}`;
    const ci = (pr && CI_WORDS[pr.ci]) || { text: 'CI —', tone: 'none' };
    const since = open.length ? at(open[0].since) : 0, active = at(it.since);
    const when = since ? `asked ${agoWord(since, now)}${agoWord(since, now) === 'now' ? '' : ' ago'}` : st.tone === 'work' ? 'active now' : active ? (agoWord(active, now) === 'now' ? 'active now' : `${agoWord(active, now)} ago`) : '';
    return {
      key: str(it.key) || str(it.name), title: str(it.title), chip: str(chip), live,
      stage: { segs: steps.map(x => ({ label: str(x.label), done: !!x.done, cur: !!x.cur })), label: done ? 'Done' : cur >= 0 ? str(steps[cur].label) : '', at: cur >= 0 ? cur + 1 : done ? steps.length : 0, of: steps.length },
      asks: open.length,
      activity: recentActivity(it, messages, { now }),
      meta: isReviewItem(it) ? reviewMeta(it) : { branch: branches.length === 1 ? branches[0] : branches.length ? `${branches.length} branches` : '', pr: { text: prText, none: !prs.length }, ci },
      when,
    };
  }

  function step(i, d, n) {
    if (!n) return -1;
    if (i < 0) return d > 0 ? 0 : n - 1;
    return (i + d + n) % n;
  }

  function actTarget(item, primaryOf) {
    if (!item || typeof primaryOf !== 'function') return null;
    const p = primaryOf(item.path);
    if (!p || p.disabled) return null;
    return { path: item.path, id: p.id, label: str(p.label), consequence: str(p.consequence), run: p.run };
  }

  function alsoFound(n, q, key) {
    if (!(n > 0) || !str(q).trim() || !str(key)) return '';
    return `${n} file${n === 1 ? ' mentions' : 's mention'} “${str(q).trim()}” in ${key} · ⌘⇧F to search code`;
  }

  function fileCount(answer) {
    if (Array.isArray(answer)) return new Set(answer.map(m => m && (m.path || m.file)).filter(Boolean)).size;
    const a = answer || {};
    for (const k of ['files', 'results', 'matches']) if (Array.isArray(a[k])) return fileCount(a[k]);
    return 0;
  }


  // ---- ⌘J's grid (D36, option C) and the preview's items (option B)

  const SU = () => (typeof steputil !== 'undefined' ? steputil : require('./steputil.js'));

  // COLUMNS are the grid's columns, [id, name, tone]: steputil's BUCKETS (the states every surface
  // names, in their order, by their words), the fleet in one read, with the counts Home and the
  // switcher show. Read when used, as steputil loads after this file.
  const BUCKET_COLUMN = { you: 'you', stopped: 'stopped', working: 'work', waiting: 'wait', idle: 'idle', parked: 'park' };
  const columnTable = () => SU().BUCKETS.map(([id, name, tone]) => [BUCKET_COLUMN[id], name, tone]);
  // SOMETIMES are the columns drawn only while a workspace is in them.
  const SOMETIMES = { stopped: 'stopped', wait: 'waiting' };

  // columnOf is the grid column of an item: the column of its bucket (steputil.bucketOf).
  const columnOf = item => BUCKET_COLUMN[SU().bucketOf(item)];

  // columns are ⌘J's grid for the words typed: every column there, empty or not, so the grid keeps
  // its shape; only Stopped and Waiting are there just while a workspace is in them, whatever is typed. Inside a
  // column the latest active leads (the best match, with words); the asks of no workspace (loose)
  // close Needs you. {cols: [{id, name, tone, items, asks, refs}], flat, n, total}.
  function columns(items, q, { loose = [] } = {}) {
    const all = list(items).filter(it => it && it.path && !it.archived);
    const hit = all.filter(it => matches(it, q)), typed = words(q).length > 0;
    const ranked = hit.map((it, i) => ({ it, i, s: typed ? score(it, q) : 0, t: at(it.since) })).sort((a, b) => b.s - a.s || b.t - a.t || a.i - b.i).map(r => r.it);
    const asks = list(loose).filter(a => a && isOpenAsk(a) && !a.workspace && matches({ key: a.key, title: a.title, name: a.askedBy, status: a.detail }, q));
    const cols = columnTable().filter(([id]) => !SOMETIMES[id] || all.some(it => SU().bucketOf(it) === SOMETIMES[id])).map(([id, name, tone]) => {
      const mine = ranked.filter(it => columnOf(it) === id), own = id === 'you' ? asks : [];
      return { id, name, tone, items: mine, asks: own, refs: [...mine.map(i => i.path), ...own.map(askRef)] };
    });
    return { cols, flat: cols.flatMap(c => c.refs), n: hit.length, total: all.length, asks: asks.length };
  }

  // gridMove is the selection after an arrow in the grid: up and down wrap inside the column, left
  // and right go to the nearest column that has any, keeping the row where it can. cols: [{refs}].
  function gridMove(cols, sel, dir) {
    const cs = list(cols).map(c => list(c && c.refs)), filled = cs.map((r, i) => (r.length ? i : -1)).filter(i => i >= 0);
    if (!filled.length) return '';
    const ci = cs.findIndex(r => r.includes(sel));
    if (ci < 0) return cs[filled[0]][0];
    const ri = cs[ci].indexOf(sel);
    if (dir === 'down' || dir === 'up') return cs[ci][step(ri, dir === 'down' ? 1 : -1, cs[ci].length)];
    const fi = filled.indexOf(ci), to = filled[(fi + (dir === 'right' ? 1 : -1) + filled.length) % filled.length];
    return cs[to][Math.min(ri, cs[to].length - 1)];
  }

  const STATUS_LETTERS = { added: 'A', new: 'A', untracked: 'A', deleted: 'D', removed: 'D', renamed: 'R', modified: 'M' };

  // previewEntries are what → steps through in ⌘J's preview, in the order it draws them: the changed
  // files (the first max, more counting the rest), then the PRs. files: /api/changes files and
  // deleted paths; prs: [{repo, url, number, state, ci}]. {entries: [{kind: 'file', path, name, dir,
  // letter} | {kind: 'pr', url, ref, state, ci}], files, more, prs}.
  function previewEntries({ files = [], deleted = [], prs = [], max = 6 } = {}) {
    const rel = f => str(f.rel || f.path), all = [
      ...list(files).filter(f => f && f.path).map(f => ({ kind: 'file', path: str(f.path), rel: rel(f), letter: f.untracked ? 'U' : STATUS_LETTERS[str(f.status).toLowerCase()] || str(f.status).slice(0, 1).toUpperCase() || 'M' })),
      ...list(deleted).map(d => (typeof d === 'string' ? { path: d, rel: d } : d)).filter(d => d && d.path).map(d => ({ kind: 'file', path: str(d.path), rel: rel(d), letter: 'D' })),
    ].map(f => { const parts = f.rel.split('/'); return { kind: 'file', path: f.path, name: parts.pop(), dir: parts.join('/'), letter: f.letter }; });
    const shown = all.slice(0, Math.max(0, max));
    const prRows = list(prs).filter(p => p && p.url).map(p => ({ kind: 'pr', url: str(p.url), ref: `${str(p.repo).split('/').pop() || 'PR'}#${p.number || (str(p.url).match(/\/pull\/(\d+)/) || [])[1] || '?'}`, state: str(p.state).toLowerCase(), ci: str(p.ci).toLowerCase() }));
    return { entries: [...shown, ...prRows], files: all.length, more: all.length - shown.length, prs: prRows.length };
  }

  // drillStep moves the pick inside the preview: it stops at the ends, the list being short.
  const drillStep = (i, d, n) => (n > 0 ? Math.min(n - 1, Math.max(0, i + d)) : -1);

  // askBlock is what ⌘J's preview says of an open ask under the chip: { label, title, detail, opts },
  // null when that is nothing. said is what the chip and the session rows already say. Several
  // questions show once each, under a label that counts them: the ask's title starts with the first
  // one, so it is left out. One question shows its title unless the chip said it, and then only
  // when something else is left to show: a detail alone (a list of PRs) has no sentence, so the
  // title stays to say what is asked, unless a session row (rows) says it on the line above.
  function askBlock(ask, said = [], rows = []) {
    const a = ask || {}, arr = v => (Array.isArray(v) ? v : []);
    const sameText = (x, y) => !!x && String(x).trim().toLowerCase() === String(y || '').trim().toLowerCase();
    const fresh = text => (text && !arr(said).some(x => sameText(x, text)) ? text : '');
    const qs = arr(a.questions).filter(q => q && q.text), title = String(a.title || '').trim(), detail = fresh(clipText(a.detail, 160));
    if (qs.length > 1) return { label: `${qs.length} ${a.kind === 'question' || a.kind === 'poll' ? 'questions' : 'decisions'}`, title: '', detail: '', opts: qs.map(q => String(q.text)).slice(0, 4) };
    const opts = arr(qs.length ? qs[0].options : a.options).map(o => (typeof o === 'string' ? o : o && (o.label || o.text))).filter(Boolean).slice(0, 4);
    const shown = fresh(title) || (detail && !arr(rows).some(x => sameText(x, title)) ? title : '');
    return shown || detail || opts.length ? { label: 'The ask', title: shown, detail, opts } : null;
  }

  return { get COLUMNS() { return columnTable(); }, get PARKED() { return parkedWord(); }, get QUIET() { return quietWord(); }, stateWord, TURN_WORD, askBlock, toolWords, youWords, activityWords, columnOf, columns, gridMove, previewEntries, drillStep, isOpenAsk, clipText, KIND_SECTIONS, HIDDEN, LOOSE, askRef, agoWord, recentActivity, previewOf, stepOf, restStep, stepGuess, stepHTML, stepPill, stepTip, byStep, matches, score, highlight, results, emptyState, NO_MATCH, countLine, whoActs, nextLine, step, actTarget, alsoFound, fileCount };
})();

if (typeof module !== 'undefined') module.exports = wsjumputil;
