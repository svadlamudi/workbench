'use strict';
// chiputil.js: the one state chip of a workspace (D33, chip A). chipOf(item, ctx) answers what the
// header's right end and the hover card's row show for it: {state, tone, icon, pulse, word, detail,
// nosep, age, count, action {label, kind: 'primary' | 'quiet', tip, disabled, own}, target, tip}. An
// action with own is the step's one primary (Send round, Submit, Resume…): the chip carries it in
// every state, and its segment runs it; target is where a click on the rest of the chip goes. One
// frame for every state: only the tone, the label and the width change. The tone keeps its meaning
// (orange you act, blue working, red failed, green done, grey idle or paused, yellow blocked on
// others); the action segment is orange only when you act. html(chip, opts) is the one renderer the
// header and the card share; with several asks it draws the stepper ‹ 1 of 2 › (stepAsk moves it,
// both ways, around the ends), and the word then names the ask's kind without a number, so it
// never counts one thing beside a counter of another. afar(chip, item) is the chip as another workspace's card shows it: a
// segment that would answer, send, publish or commit there becomes one that goes to where it is
// done. No DOM, so the node tests load it; the browser sees the global chiputil.

const chiputil = (() => {
  const S = typeof steputil !== 'undefined' ? steputil : require('./steputil.js');
  const list = v => (Array.isArray(v) ? v : []);
  const str = v => (v == null ? '' : String(v));
  const esc = s => str(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;
  const isOpen = a => !!a && (a.state == null || a.state === 'open');

  const STATES = ['work', 'turn', 'hand', 'drafts', 'ci', 'stop', 'pause', 'idle', 'done', 'multi', 'wait', 'watch'];
  const TONES = ['you', 'work', 'fail', 'done', 'idle', 'wait'];
  // QUIET are the primaries whose segment stays grey: taking a pause back and cleaning up are never
  // urgent, so the orange stays rare.
  const QUIET = new Set(['stop-pending', 'resume-watch', 'review-cleanup', 'publish-kept']);
  const TERMINAL_TIP = 'Click opens the agent\'s terminal tab';
  // RUNS_AFAR are the primaries a card may run for a workspace that is not on screen: they resume or
  // continue the agent, open a dialog that asks first, or only go somewhere. Any other primary
  // answers, sends, publishes, pushes or merges for the user, so from afar the card goes to its spot
  // (GOES_AFAR: the label and the pane it is done in; Open and the workspace for one not listed).
  const RUNS_AFAR = new Set(['start', 'resume', 'signin-resume', 'stop-pending', 'resume-watch', 'review-cleanup', 'answer-ask', 'handoff-decide', 'reply-pr', 'rereview']);
  const GOES_AFAR = {
    'plan-answers': ['Decide…', 'plan'], 'send-round': ['Review drafts', 'comments'], publish: ['Review drafts', 'comments'], 'publish-gh': ['Review drafts', 'comments'],
    'publish-kept': ['Review drafts', 'comments'], 'move-drafts': ['Review drafts', 'comments'], approve: ['Review…', 'rounds'], 'approve-gh': ['Review…', 'prs'],
    'merge-run': ['Open PRs', 'prs'], 'push-fix': ['Open PRs', 'prs'],
  };
  const DECISIONS = new Set(['gate', 'decision']);
  // ACT_ICONS is each segment's icon (icons.js), by its action's id (the header's answer-ask by the
  // action crewutil.askAction picks: answer-ask:<id>), for a header with no room for its words
  // (wsheader's fitChip, step 7): the words are then its aria-label and tooltip. Two are the app's
  // own marks, not of icons.js, so an action wears the one icon it has everywhere (MARKS): Clean up's
  // broom (the Review board's, railpreview.js) and Home's anvil (the rail's and the Tree's,
  // anvilutil.js). LABEL_ICONS go first where one action says different things (Merge's run pauses
  // or resumes; an ask on Home is replied to or opened there; a reply decides).
  const ACT_ICONS = {
    start: 'play', resume: 'play', 'stop-pending': 'play', 'signin-resume': 'log-in', 'devenv-turn': 'log-in',
    'send-round': 'send', 'plan-answers': 'send', publish: 'upload', 'publish-kept': 'upload', 'push-fix': 'upload',
    'merge-run': 'merge', 'reply-pr': 'comment', 'handoff-decide': 'signpost', 'start-review': 'eye', rereview: 'eye',
    'resume-watch': 'eye', 'move-drafts': 'move', 'approve-gh': 'check', approve: 'check', 'review-cleanup': 'broom',
    unpark: 'play', 'clean-up': 'broom', 'open-checks': 'pr',
    'answer-ask:compose': 'comment', 'answer-ask:needs': 'anvil', 'answer-ask:plan': 'signpost', 'answer-ask:handoff': 'eye',
    'answer-ask:prs': 'pr', 'answer-ask:rounds': 'rounds', 'answer-ask:act': 'pr',
  };
  const MARKS = new Set(['broom', 'anvil']);
  const LABEL_ICONS = [[/^Reply\b/, 'comment'], [/^Pause\b/, 'pause'], [/^Resume merge\b/, 'play'], [/^Decide\b/, 'signpost']];
  const actIcon = (act, sub = '') => {
    if (!act || !act.id) return '';
    const byLabel = LABEL_ICONS.find(([re]) => re.test(str(act.label)));
    return byLabel ? byLabel[1] : ACT_ICONS[sub ? `${act.id}:${sub}` : act.id] || '';
  };

  // age is how long ago since was, the chip's way: now, 4m, 2h, 3d.
  function age(since, now = Date.now()) {
    const t = typeof since === 'number' ? since : Date.parse(str(since));
    if (!Number.isFinite(t) || !t) return '';
    const m = Math.max(0, Math.floor((now - t) / 60000));
    return m < 1 ? 'now' : m < 60 ? `${m}m` : m < 60 * 48 ? `${Math.floor(m / 60)}h` : `${Math.floor(m / 1440)}d`;
  }

  const curStep = it => list(it.stage && it.stage.steps).find(s => s.cur) || null;
  const realAsks = it => list(it.asks).filter(a => isOpen(a) && !S.isStepAsk(a));
  const firstNumber = text => { const m = /\d+/.exec(str(text)); return m ? +m[0] : 0; };
  const baseName = p => str(p).split('/').filter(Boolean).slice(-2).join('/');
  const plain = text => str(text).replace(/^(You|Agent|Waiting|Stopped|Blocked):\s*/i, '').replace(/^Waiting on\s+/i, '');

  // ASK_NOUN is the chip's word for an ask of a kind; a kind not listed takes its step's word (a PR
  // that can merge: Decide). A merge run that stopped asks as blocked, its title "Merge stopped: …"
  const ASK_NOUN = {
    question: 'Question', poll: 'Question', turn: 'Your turn', waiting: 'Your turn', comment: 'PR comment', 'round-error': 'Round stuck',
    signin: 'Sign-in needed', devenv: 'Dev env', 'devenv-turn': 'Dev env is yours', blocked: 'Blocked', inbox: 'PR update',
    'review-request': 'Review requested', cleanup: 'Clean up',
  };

  // askLine is what an ask's title asks, for the chip's detail: a count at its start ("2 decisions:",
  // the chip's word says it) and the workspace's key (the header and the card print it beside the
  // chip) are dropped, and of a question that runs over several sentences only the last one that
  // asks stays (the one ending in "?", else the last; of decisions, only one ending in "?").
  // The whole title stays the chip's tooltip. askLong is the title with only its lead dropped: what
  // the header shows instead where it has the room.
  const QUESTIONS = new Set(['question', 'poll']), DECISION_KINDS = new Set(['decision', 'gate']);
  const asksItself = text => /\?\s*$/.test(str(text)) || /^[A-Z][A-Z0-9]*-\d+\b/.test(str(text).trim());
  const COUNT_LEAD = /^\d+\s+(?:decisions?|questions?|asks?)\s*[:·,–—-]\s*/i, SEPS = /^[\s:·,–—-]+/;
  const flat = title => str(title).replace(/\s+/g, ' ').trim();
  // the key goes only where a separator (or nothing) follows it: one that runs on into the sentence
  // ("PROJ-15's alert fires…", "PROJ-151 needs…") is part of what is asked and stays
  function unled(whole, key) {
    const k = str(key).trim(), text = whole.replace(COUNT_LEAD, ''), rest = text.slice(k.length);
    return k && text.toLowerCase().startsWith(k.toLowerCase()) && (!rest || SEPS.test(rest)) ? rest.replace(SEPS, '') : text;
  }
  const said = (text, whole) => (text && text !== whole ? text.replace(/^./, c => c.toUpperCase()) : whole);
  function askLine(title, key, kind) {
    const whole = flat(title);
    let text = unled(whole, key);
    if (QUESTIONS.has(str(kind)) || DECISION_KINDS.has(str(kind))) {
      const parts = text.split(/(?<=[.?!])\s+(?=\S)/).filter(Boolean), asked = parts.filter(p => /\?$/.test(p));
      text = asked[asked.length - 1] || (QUESTIONS.has(str(kind)) ? parts[parts.length - 1] : '') || text;
    }
    return said(text, whole);
  }
  const askLong = (title, key) => { const whole = flat(title); return said(unled(whole, key), whole); };

  // yours words a step that is the user's: the noun of what waits, then its detail. several tells
  // the chip steps through more than one ask: the counter beside the word counts the asks, so the
  // word counts nothing ("Decision · … ‹ 2 of 2 ›", never "1 decision · … 2 of 2").
  function yours(it, step, ask, several = false) {
    const a = ask || {}, kind = str(a.kind);
    if (kind === 'decision' || kind === 'gate') {
      const n = Math.max(1, list(a.questions).length);
      const detail = askLine(a.title, it.key, kind), whole = flat(a.title), long = askLong(a.title, it.key);
      return { state: 'turn', word: several ? (n === 1 ? 'Decision' : 'Decisions') : plural(n, 'decision'), detail, whole: whole !== detail ? whole : '', long: long !== detail ? long : '' };
    }
    if (kind === 'drafts') {
      const n = +a.count || firstNumber(a.title) || 1;
      return several ? { state: 'drafts', word: 'Drafts', detail: `${n} to submit` } : { state: 'drafts', word: plural(n, 'draft'), detail: 'to submit', nosep: true };
    }
    const review = it.kind === 'review' || it.kind === 'review-request';
    const handoff = ['handoff', 'review', 'qa'].includes(kind) || (!ask && !review && step.word === 'Review');
    if (handoff && !review) {
      const r = S.roundsOf(it.ticket), files = +it.changed > 0 ? plural(+it.changed, 'file') : '';
      // the comments the round carries once a draft goes (comments.js: item.draftsGoing;
      // commentsutil.sendLabel's one number, the drafts and the open comments sent again, r29), else
      // the server's count of drafts; open comments alone make no round; the drafts left out are said
      // in the tooltip alone
      const g = it.draftsGoing, n = g ? ((+g.all || 0) - (+g.again || 0) > 0 ? +g.all : 0) : r.drafts, tail = g && +g.out > 0 ? { tail: ` · ${+g.out} left out` } : {};
      if (n) return several ? { state: 'drafts', word: 'Drafts', detail: `${plural(n, 'comment')} for round ${r.next}`, ...tail } : { state: 'drafts', word: plural(n, 'comment'), detail: `for round ${r.next}`, nosep: true, ...tail };
      // an answered round counts what changed since it, once read (item.sinceRound), never the whole change
      const since = it.sinceRound && +it.sinceRound.n === r.sent && +it.sinceRound.files > 0 ? plural(+it.sinceRound.files, 'file') : '';
      if (r.sent) { const note = S.reviewNote(it); return { state: 'hand', word: note[0].toUpperCase() + note.slice(1), detail: since }; }
      return { state: 'hand', word: 'Hand-off ready', detail: files };
    }
    if (ask) {
      const detail = askLine(a.title, it.key, kind), whole = flat(a.title), long = askLong(a.title, it.key);
      // a question whose words read as one ("R-04 is partial (QA 9): accept it or send it back?", or
      // a criterion by its id) needs no "Question" before it: the chip's colour and icon say it is
      // an ask. bare leaves the word out where the detail shows; the tooltip keeps it.
      const bare = QUESTIONS.has(kind) && !!detail && asksItself(whole || detail);
      return { state: 'turn', word: ASK_NOUN[kind] || step.word || 'Your turn', detail, bare, whole: whole !== detail ? whole : '', long: long !== detail ? long : '' };
    }
    return { state: 'turn', word: step.word || 'Your turn', detail: plain(step.next) };
  }

  // stepAsk is the ask the stepper shows after a step from at (0 the first) by dir (+1 next, -1
  // back) among of asks: it goes round at both ends, and stays put with one ask or none.
  function stepAsk(at, of, dir) {
    const n = Math.max(0, Math.floor(+of || 0));
    if (n < 2) return 0;
    const i = Math.min(Math.max(0, Math.floor(+at || 0)), n - 1);
    return (i + (dir < 0 ? -1 : 1) + n) % n;
  }

  const segment = (primary, fallback) => (primary && primary.label
    ? { id: str(primary.id), label: str(primary.label), kind: QUIET.has(primary.id) ? 'quiet' : 'primary', tip: str(typeof primary.disabled === 'string' && primary.disabled ? primary.disabled : primary.consequence), disabled: !!primary.disabled, own: true }
    : fallback || null);

  // chipOf is the chip of item. ctx: {primary ({id, label, consequence, disabled}, the header's one
  // primary for it; an off one says why as its tip), now, activity ({lastLine, writing, exitCode, exitReason}), pr (dashutil.prSummary
  // of its ticket), canClean, askAt (which of its asks shows, 0 the first)}.
  function chipOf(item, ctx) {
    const it = item || {}, c = ctx || {}, step = it.step || S.fallback(it), a = c.activity || {}, now = c.now || Date.now();
    const cur = curStep(it), at = cur ? str(cur.label) : '', since = age(it.since, now);
    const out = (state, tone, o) => {
      const chip = { state, tone, icon: 'dot', pulse: false, word: '', detail: '', nosep: false, age: '', count: null, action: null, target: { kind: 'terminal' }, ...o };
      if (chip.detail === chip.word) chip.detail = '';
      chip.tip = tipOf(chip);
      return chip;
    };
    const run = action => (action ? { kind: 'primary' } : { kind: 'terminal' });

    if (step.tone === 'fail') {
      // one tone per chip: the red says the agent stopped, and its segment stays neutral, so orange
      // is only ever an ask of yours
      const seg = segment(c.primary), action = seg && { ...seg, kind: 'quiet' };
      const exit = a.exitCode == null || a.exitCode === '' ? '' : `exit ${a.exitCode}`;
      // one the server says Resume cannot continue reads as Home's row does, its reason the tip's
      const cant = S.cantResume(it);
      if (cant) return out('stop', 'fail', { icon: 'x', word: "Can't resume", detail: [cant.line, at ? `during ${at}` : ''].filter(Boolean).join(' · '), action, target: run(action), why: cant.why });
      const word = step.word === 'Sign in' ? 'Signed out' : 'Agent stopped';
      return out('stop', 'fail', { icon: 'x', word, detail: [at ? `during ${at}` : '', exit].filter(Boolean).join(' · '), action, target: run(action),
        why: str(a.exitReason) && a.exitReason !== `status ${a.exitCode}` ? str(a.exitReason) : '' });
    }
    // Parked says so and how long, in grey: never the red of a stop, never an action to start a session
    // a ticket's own goes back through the lane chooser: nothing recorded the lane it was parked from
    // Quiet (it rests on its own, steputil.restOf) says so and how long, with nothing to undo: it
    // wakes as soon as anything of it moves
    if (step.word === 'Parked' || step.word === 'Quiet') {
      const action = step.word === 'Parked' && it.key && it.ticket ? { id: 'unpark', label: 'Unpark…', kind: 'quiet', tip: 'Pick the lane it goes back to; nothing starts by itself', disabled: false } : null;
      return out('park', 'idle', { icon: 'pause', word: step.word, age: since, action, target: { kind: action ? 'unpark' : 'workspace' } });
    }
    if (step.word === 'Paused') {
      const action = segment(c.primary);
      return out('pause', 'idle', { icon: 'pause', word: 'Paused', detail: at ? `at ${at}` : '', age: since, action, target: run(action) });
    }
    if (step.actor === 'you') {
      const asks = realAsks(it), n = asks.length, i = n ? Math.min(Math.max(0, +c.askAt || 0), n - 1) : 0, ask = asks[i] || null;
      const y = yours(it, step, ask, n > 1);
      // the primary acts on the step's own ask, the first; another ask shown goes to its own spot
      const own = i === 0 ? segment(c.primary) : null;
      const action = own || (ask ? { label: S.askLabel(ask, 'Open'), kind: 'primary', tip: str(ask.title), disabled: false } : null);
      return out(n > 1 ? 'multi' : y.state, step.tone === 'wait' ? 'wait' : 'you', { word: y.word, detail: y.detail, whole: y.whole || '', long: y.long || '', nosep: !!y.nosep, bare: !!y.bare, ...(y.tail ? { tail: y.tail } : {}),
        count: n > 1 ? { at: i + 1, of: n } : null, action, target: own ? { kind: 'primary' } : ask ? { kind: 'ask', ask } : { kind: 'workspace' } });
    }
    if (step.tone === 'work') {
      const doing = /pausing after/i.test(str(step.next)) ? 'pausing after this step' : a.writing ? `writing ${baseName(a.writing)}` : str(a.lastLine) || plain(step.next) || str(it.status);
      // the step's primary stays on the chip while the agent works (a round to send, a review to
      // submit): the segment runs it, the rest of the chip opens the agent's terminal
      return out('work', 'work', { pulse: true, word: 'Working', detail: doing, age: since, action: segment(c.primary) });
    }
    if (step.tone === 'done') {
      const pr = c.pr && list(c.pr.prs)[0];
      const ref = pr ? (list(c.pr.prs).length > 1 ? plural(list(c.pr.prs).length, 'PR') : `${str(pr.repo)}#${pr.number || '?'}`) : '';
      const action = segment(c.primary) || (c.canClean ? { id: 'clean-up', label: 'Clean up…', kind: 'quiet', tip: 'Shows what it removes', disabled: false } : null);
      const target = c.primary ? { kind: 'primary' } : action ? { kind: 'cleanup' } : { kind: 'terminal' };
      return out('done', 'done', { icon: 'check', word: /^merged/i.test(str(step.next)) ? 'Merged' : /^approved/i.test(str(step.next)) ? 'Approved' : 'Done', detail: ref, age: since, action: action && { ...action, kind: 'quiet' }, target });
    }
    const red = c.pr ? list(c.pr.prs).filter(p => p && p.ci === 'red') : [];
    if (red.length && !c.primary) {
      const where = red.length === 1 ? `${str(red[0].repo)}#${red[0].number || '?'}` : plural(red.length, 'PR');
      return out('ci', 'fail', { icon: 'x', word: 'CI failing', detail: `checks on ${where}`, age: since,
        action: { id: 'open-checks', label: 'Open checks', kind: 'quiet', tip: 'Opens the PRs pane on the failing checks', disabled: false }, target: { kind: 'checks' } });
    }
    const action = segment(c.primary);
    if (step.tone === 'wait') return out('wait', 'wait', { word: step.word === 'Queue' ? 'Queued' : 'Blocked', detail: plain(step.next), age: since, action, target: run(action) });
    if (step.word === 'Watching') return out('watch', 'idle', { word: 'Watching', detail: plain(step.next), age: since, action, target: run(action) });
    return out('idle', 'idle', { word: step.word === S.NO_AGENT ? S.NO_AGENT : 'Idle', detail: plain(step.next) || 'nothing running', age: since, action, target: run(action) });
  }

  // tipOf is the chip's own text in full, for a screen reader and for the label when it is cut:
  // the word and its detail (the ask's whole title, less the count and key that lead it, where the
  // detail is only what it asks), and
  // why it stopped. What a click does is each control's own tooltip.
  function tipOf(chip) {
    const detail = chip.long || chip.whole || chip.detail, label = chip.word + (detail ? (chip.nosep ? ' ' : ': ') + detail : '');
    return label + (chip.tail || '') + (chip.why ? ` (${chip.why})` : '');
  }

  // afar is chip as a card of another workspace draws it and as a click on it there acts (D30, rule
  // 0.6): what is safe from afar stays; a segment that would act for the user unseen names the spot
  // it is done at instead, and the click opens it there with nothing sent.
  function afar(chip, item) {
    const c = chip || {}, act = c.action;
    if (!act || !act.own || RUNS_AFAR.has(act.id)) return c;
    const [label, spot] = GOES_AFAR[act.id] || ['Open', 'workspace'];
    const ask = spot === 'plan' ? list((item || {}).asks).find(a => isOpen(a) && DECISIONS.has(str(a.kind))) : null;
    const out = { ...c, action: { label, kind: act.kind, tip: `Opens it there, ready for you; nothing is sent from here (${act.label})`, disabled: false, afar: true },
      target: ask ? { kind: 'ask', ask } : { kind: 'spot', spot } };
    out.tip = tipOf(out);
    return out;
  }

  // short is a segment's label without its aside ("Send 1 answer · 1 as recommended"): the card's
  // row is narrow, and the tooltip keeps the whole of it.
  const short = label => str(label).split(' · ')[0];

  // verb is a segment's label at its shortest, for a tile too narrow for the label: its verb and
  // at most one more word, with the … of a dialog kept ("Send round 2 to agent" is "Send round",
  // "Start new session…" is "Start…").
  function verb(label) {
    const text = short(label).trim(), asks = /…$/.test(text), words = text.replace(/…$/, '').split(/\s+/).filter(Boolean);
    if (words.length < 2 || text.length <= 14) return text;
    if (/^sign in\b/i.test(text)) return 'Sign in';
    const two = /^(send|open|review|pull)$/i.test(words[0]) && words[1] && !/^(new|the|a|an|its|in|to|&|\d+)$/i.test(words[1]) ? `${words[0]} ${words[1]}` : words[0];
    return two + (asks ? '…' : '');
  }

  const ICONS = { x: ['x', 13], pause: ['pause', 12], check: ['check', 13] };

  // html draws the chip. opts: {full (the card's row: the chip takes the row, the segment at its
  // end), brief (a card that lists the asks itself below: the state word and the segment only, no
  // detail and no stepper, so no ask is said twice), icon (name, size) => svg, quiet (draw a
  // primary segment grey: the spot it points at is open and has the screen's orange), seg
  // (attributes for the segment), label (segment label => the one to draw)}. The label (.cl) is
  // what moves when the stepper changes the ask; the stepper is ‹ 1 of 2 ›, two real buttons.
  function html(chip, { full = false, brief = false, icon = () => '', quiet = false, seg = '', label: relabel = null } = {}) {
    const c = chip || {}, glyph = ICONS[c.icon];
    const mark = glyph ? icon(glyph[0], glyph[1]) : `<span class="cdot${c.pulse ? ' pulse' : ''}"></span>`;
    const act = c.action;
    const go = act && act.kind === 'primary' && !quiet;
    const label = act ? (relabel ? relabel(act.label) : full ? short(act.label) : act.label) : '';
    const segTip = act ? (act.tip && label !== act.label ? `${act.label}: ${act.tip}` : act.tip || act.label) : '';
    const word = brief && c.count ? plural(c.count.of, 'ask') : c.word;
    const detail = brief ? '' : c.detail, count = brief ? null : c.count;
    const said = brief ? word : c.tip;
    const nav = (dir, name, key, glyphName) => `<button type="button" class="cnb" data-chip-step="${dir}" tabindex="-1" aria-label="${name}" title="${name} (${key})">${icon(glyphName, 12)}</button>`;
    return `<span class="sc${full ? ' full' : ''}${brief ? ' brief' : ''}${act ? ' has-seg' : ''}${count ? ' has-nav' : ''}" data-chip="${esc(c.state)}" data-tone="${esc(c.tone)}" role="button" tabindex="0" aria-label="${esc(said)}">`
      + `<span class="ci">${mark}</span><span class="cl">${c.bare && detail ? '' : `<span class="cw">${esc(word)}</span>`}`
      + (detail ? `<span class="cd${c.bare ? ' lead' : c.nosep ? ' nosep' : ''}">${esc(detail)}</span>` : '')
      + (c.age && !brief ? `<span class="ct">${esc(c.age)}</span>` : '') + '</span>'
      + (full ? '<span class="csp"></span>' : '')
      + (count ? `<span class="cnav" role="group" aria-label="Ask ${count.at} of ${count.of}">${nav(-1, 'Previous ask', '←', 'chevron-left')}<span class="cn">${count.at} of ${count.of}</span>${nav(1, 'Next ask', '→', 'chevron-right')}</span>` : '')
      + (act ? `<button class="cseg ${go ? 'go' : 'q'}" data-chip-act${seg ? ' ' + seg : ''}${act.disabled ? ' disabled aria-disabled="true"' : ''} title="${esc(segTip)}">${esc(label)}</button>` : '')
      + '</span>';
  }

  // place is where the header's chip starts on its line (x, in the line's own coordinates): at the
  // line's true centre where that clears the left group's end (leftEnd) and the right group's start
  // (rightStart) by clear px each side; else in the middle of the gap between them, its two sides
  // equal (the owner's rule: a long title never leaves the chip against it with the room on its right).
  const CLEAR = 16;
  function place({ left, width }, leftEnd, rightStart, w, clear = CLEAR) {
    const centre = left + (width - w) / 2;
    if (centre >= leftEnd + clear && centre + w <= rightStart - clear) return centre;
    return leftEnd + (rightStart - leftEnd - w) / 2;
  }

  return { STATES, TONES, QUIET, RUNS_AFAR, GOES_AFAR, ACT_ICONS, MARKS, TERMINAL_TIP, CLEAR, age, actIcon, chipOf, afar, short, verb, stepAsk, askLine, askLong, tipOf, html, place };
})();

if (typeof module !== 'undefined') module.exports = chiputil;
