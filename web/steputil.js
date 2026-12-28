'use strict';
// steputil.js: the one "what's next" of a workspace. stepOf(item, ctx) answers item.step = {word,
// actor, count, tone, next, primary}: the one word every surface shows (Reply · Answer · Decide ·
// Review · Sign in · Queue · Working · Watching · Blocked · Done · Idle · Stopped · Paused), who acts,
// how many asks wait for you, the colour it takes, the header's Next sentence and the id of the
// header primary that acts on it ('' for none). The inventory computes it once per item
// (inventory.js); the header, Home, the Board's chips, the rail, the Tree and ⌘J
// read it and never derive their own. No DOM, so the node tests load it; the browser sees it as the
// global steputil.

const steputil = (() => {
  const RV = typeof reviewutil !== 'undefined' ? reviewutil : require('./reviewutil.js').reviewutil;
  const list = v => (Array.isArray(v) ? v : []);
  const str = v => (v == null ? '' : String(v));
  const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;
  const isOpen = a => !!a && (a.state == null || a.state === 'open');
  // restOf says how a workspace set aside rests, the one place the two are told apart and worded
  // (the rail, the header, Home and the Map read it): 'parked' when you parked it (its card is in
  // the parked lane; an item with no card is taken at its word), 'quiet' when nothing of it moved
  // for over a week, it asks nothing and no agent works (the inventory's parked flag on a card in
  // any other lane), with the days since. {kind, word, days, text: "Parked" | "Quiet · 9d", why},
  // null for a workspace that is neither. One word, one meaning: Parked is never the quiet one.
  const REST_DAY = 86400000;
  function restOf(item, now = Date.now()) {
    const it = item || {};
    if (!it.parked && !(it.card && str(it.card.lane) === 'parked')) return null;
    if (!it.card || str(it.card.lane) === 'parked') return { kind: 'parked', word: 'Parked', days: 0, text: 'Parked', why: 'Parked by you: nothing runs until you take it up again' };
    const at = Date.parse(str(it.since)), days = at ? Math.max(0, Math.floor((now - at) / REST_DAY)) : 0, text = days ? `Quiet · ${days}d` : 'Quiet';
    return { kind: 'quiet', word: 'Quiet', days, text, why: `${text}: nothing of it moved for over a week, and it waits on no one` };
  }
  // REST_WORDS name the bucket that holds both, for a count of the two together.
  const REST_WORDS = 'Parked & quiet';
  // restName names a section of resting workspaces by what they are: Parked when you parked every
  // one, Quiet when each rests on its own, REST_WORDS when it holds both (a hidden or done one, which
  // restOf does not word, counts as Parked).
  function restName(items, now = Date.now()) {
    const kinds = new Set(list(items).map(it => (restOf(it, now) || { kind: 'parked' }).kind));
    return kinds.size > 1 ? REST_WORDS : kinds.has('quiet') ? 'Quiet' : 'Parked';
  }
  // isParked and isQuiet say a workspace's place (placeOf) is Parked or Quiet: the Map's areas, the
  // Tree's folds, the rail's section and ⌘J's sections read them, as the chips read placeOf.
  const isParked = (item, now) => placeOf(item, now) === 'parked';
  const isQuiet = (item, now) => placeOf(item, now) === 'quiet';
  // lastQuestion is the question of a longer text, the one rule for every surface that leads with
  // what is asked (Home's rows, the header's chip): the text on one line, its last sentence ending
  // in a question mark, without a leading "and", "but" or "so", capitalised. '' when it asks nothing.
  function lastQuestion(text) {
    const asked = str(text).replace(/\s+/g, ' ').trim().split(/(?<=[.?!;])\s+/).map(p => p.trim()).filter(p => p.endsWith('?')).pop() || '';
    return asked.replace(/^(and|but|so)\s+/i, '').replace(/^./, c => c.toUpperCase());
  }
  // blocksOf splits a message into its blocks, markdown marks out: a paragraph, a list item or a
  // heading. A blank line ends a block and a line with a marker starts one; a line without one goes
  // on with the open block, except right after a list item, where only an indented line goes on
  // with the item (an agent writes its question right under a list, flush left).
  const MARK = /^\s*(#{1,6}\s+|[-*+]\s+|\d+[.)]\s+|>\s?)/, ITEM = /^\s*([-*+]|\d+[.)])\s+/, INDENT = /^( {2,}|\t)/;
  function blocksOf(text) {
    const blocks = [];
    let open = false, inItem = false;
    for (const raw of str(text).replace(/\r/g, '').split('\n')) {
      const line = raw.replace(MARK, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/\*\*|__|~~|`+/g, '').trim();
      if (!line) { open = false; continue; }
      const goesOn = open && !MARK.test(raw) && (!inItem || INDENT.test(raw));
      if (goesOn) blocks[blocks.length - 1] += ' ' + line;
      else { blocks.push(line); inItem = ITEM.test(raw); }
      open = true;
    }
    return blocks;
  }
  // questionOf is the question of a message, the one rule for Home's rows and the header: the last
  // block that asks, and in it its last question (lastQuestion). '' when it asks nothing.
  const questionOf = text => blocksOf(text).map(lastQuestion).filter(Boolean).pop() || '';

  const WORDS = ['Reply', 'Answer', 'Decide', 'Review', 'Sign in', 'Queue', 'Working', 'Watching', 'Blocked', 'Done', 'Idle', 'Stopped', 'Paused', 'Parked', 'Quiet', 'No agent yet'];
  const ACTORS = ['you', 'agent', 'others', 'none'];
  const TONES = ['you', 'work', 'wait', 'idle', 'done', 'fail'];

  // STEP_ASK marks the ask the inventory makes of a step that is yours and has no ask of its own, so
  // every count of what needs you agrees.
  const STEP_ASK = 'step';
  const isStepAsk = a => !!a && (a.source === STEP_ASK || a.kind === 'primary');
  const SESSION_ASKS = new Set(['turn', 'waiting']);
  // In a review space the reviewer's own prompt is no ask of you while the review has a step of its
  // own: its turn ending is the first pass finishing, and a prompt yields to walking and publishing.
  const REVIEWER_ASKS = new Set(['turn', 'waiting', 'question', 'poll']);
  const YIELDED = new WeakMap();

  // ASK_WORD is the word of an ask's kind; ASK_PRIMARY the header primaries that act on it, the first
  // that applies winning; ANSWER_ASK is the header's own fallback for an ask no other primary acts on.
  const ASK_WORD = {
    turn: 'Reply', waiting: 'Reply', comment: 'Reply', 'round-error': 'Reply',
    question: 'Answer', poll: 'Answer',
    decision: 'Decide', gate: 'Decide', merge: 'Decide',
    review: 'Review', handoff: 'Review', 'review-request': 'Review', qa: 'Review', drafts: 'Review', inbox: 'Review', ci: 'Review', cleanup: 'Review',
    signin: 'Sign in', devenv: 'Queue', 'devenv-turn': 'Queue', blocked: 'Blocked',
  };
  const ANSWER_ASK = 'answer-ask';
  const ASK_PRIMARY = {
    decision: ['plan-answers', 'handoff-decide'], gate: ['plan-answers', 'handoff-decide'],
    handoff: ['send-round', 'handoff-decide', 'approve'], review: ['send-round', 'approve'], qa: ['send-round', 'approve'],
    drafts: ['move-drafts', 'publish-gh', 'publish'], 'review-request': ['start-review'],
    signin: ['signin-resume'], devenv: ['devenv-turn'], 'devenv-turn': ['devenv-turn'],
    comment: ['reply-pr'], ci: ['push-fix'], merge: ['merge-run'], 'round-error': ['send-round'],
    turn: ['send-round', 'plan-answers'], waiting: ['plan-answers'], question: ['plan-answers'],
    blocked: ['review-cleanup'],
  };

  // PRIMARY_WORD is the word of a step that is one of the header's own primaries, with no ask behind it.
  const PRIMARY_WORD = {
    'send-round': 'Review', approve: 'Review', 'plan-answers': 'Decide', 'handoff-decide': 'Decide', 'merge-run': 'Decide',
    'push-fix': 'Reply', 'reply-pr': 'Reply', 'devenv-turn': 'Queue', 'start-review': 'Review', publish: 'Review', 'publish-gh': 'Review',
    'move-drafts': 'Review', 'approve-gh': 'Review',
  };
  const BUILD_PRIMARIES = ['devenv-turn', 'plan-answers', 'send-round', 'handoff-decide', 'push-fix', 'reply-pr', 'merge-run', 'approve'];
  const REVIEW_PRIMARIES = { request: ['start-review'], first: [], yours: ['move-drafts', 'publish-gh', 'publish'], publish: ['move-drafts', 'publish-gh', 'publish', 'approve-gh'], rereview: ['move-drafts', 'publish-gh', 'publish', 'approve-gh'], approve: ['approve-gh'] };

  // DRAFT_PRIMARIES act on drafts still to go out; PUBLISH_KEPT offers those left out of a publish.
  const DRAFT_PRIMARIES = ['move-drafts', 'publish-gh', 'publish'];
  const PUBLISH_KEPT = 'publish-kept';

  const RAN = new Set(['research', 'implementing', 'verifying']);
  const AGENT_STAGES = new Set(['research', 'plan', 'implement', 'qa']);
  const STEP_VERB = { research: 'research', plan: 'plan', implement: 'implement + test', qa: 'QA', review: 'addressing your review', ship: 'working on the PRs' };

  const isReview = it => it.kind === 'review' || it.kind === 'review-request';
  const prsOf = ticket => list(ticket && ticket.repos).filter(r => r && r.pr && r.pr.url);
  const statusOf = it => str((it.ticket && (it.ticket.status || it.ticket.column)) || (it.card && it.card.lane));
  const isFinished = it => ['merged', 'done'].includes(statusOf(it));
  // isShipped reads a ticket's work as merged from its own lane or stage, never from its step, which
  // the very turn ask it should drop holds at Reply. endedTurn is a session's turn that ended there:
  // no ask, since nothing is left to do but clean up. A review space's merged or approved end yields
  // its reviewer's turn already (reviewerAsks, D38).
  const isShipped = it => !!it && !isReview(it) && (isFinished(it) || stageWord(it) === 'Shipped');
  const endedTurn = (it, a) => !!a && a.kind === 'turn' && a.source !== 'asks' && isShipped(it);
  const curOf = it => str(it.stage && it.stage.cur);
  // agentWorkingOf is an inventory item's agentWorking (inventory.js): a review space's reviewer, else
  // a session of its at work or starting. A session whose turn ended with background work left (a
  // shell, teammates, agents: the server's idle "background…" detail) is idle: the turn's end is the
  // agent's answer (bgagent-turn).
  const agentWorkingOf = it => (it.kind === 'review' && it.review && typeof it.review.working === 'boolean' ? it.review.working
    : it.state === 'work' || list(it.sessions).some(s => s && (s.state === 'working' || s.state === 'starting')));
  // helpersOf are what the item's sessions' ended turns left running (the server's session helpers):
  // teammates, background agents, workflows, never a background shell. While any runs, a round or an
  // approval waits for them (bg-hold-approve).
  const helpersOf = it => {
    const seen = new Set();
    return [...list(it && it.sessions), ...list(it && it.agents)].filter(s => s && typeof s === 'object' && !seen.has(s) && seen.add(s)).flatMap(s => list(s.helpers));
  };
  // blockersOf is what blocks review (W115): the ticket's own session while it works ("Agent (this
  // session)", run from its newest prompt), then the helpers its turns left running. Approve waits
  // for all of them, and the foot's spinner button lists them.
  const AGENT_SELF = 'Agent (this session)';
  const blockersOf = it => {
    const own = list(it && it.sessions).filter(s => s && typeof s === 'object' && str(s.agent) !== 'shell' && (s.state === 'working' || s.state === 'starting'));
    const at = own.map(s => ({ name: AGENT_SELF, kind: 'session', started: str(s.transcript && s.transcript.promptAt) }));
    if (!at.length && it && it.kind !== 'review' && roundWorking(it)) at.push({ name: AGENT_SELF, kind: 'session', started: '' });
    return [...at.slice(0, 1), ...helpersOf(it)];
  };
  // agentIdleOf says the ticket has a session of its agent alive and idle at its prompt: one Ask for
  // hand-off can type into.
  const agentIdleOf = it => list(it && it.sessions).some(s => s && typeof s === 'object' && str(s.agent) !== 'shell' && s.state === 'idle' && !(s.tmux && s.tmux.dead));
  const buildWorking = it => !!it.agentWorking || it.state === 'work' || ['working', 'starting'].includes(str(it.card && it.card.status));
  // A review space works only while its reviewer does (item.review.working, reviewflow's): a shell
  // you run there is not the review.
  const working = it => (it.kind === 'review' && it.review && typeof it.review.working === 'boolean' ? it.review.working : buildWorking(it));
  // roundWorking is working for the rounds: an agent whose turn ended with background work left (a
  // shell, teammates, agents), none of its sessions at work, has answered, its round with it, and
  // Approve is on (bgagent-turn), though the board, its card and its step show that work as working.
  const backgroundOnly = it => {
    const ss = list(it.agents || it.sessions).filter(s => s && typeof s === 'object');
    return ss.some(s => s.state === 'idle' && /^background[ :]/.test(str(s.detail))) && !ss.some(s => s.state === 'working' || s.state === 'starting');
  };
  const roundWorking = it => (it.kind !== 'review' && backgroundOnly(it) ? false : working(it));

  // roundsOf numbers a ticket's rounds from its review summary (the dashboard's): next the round a
  // send makes, sent the last one sent (0 before any), queued those still to reach the agent.
  function roundsOf(ticket) {
    const r = (ticket && ticket.review) || {};
    const next = Math.max(1, +r.round || 1), queued = list(r.queued);
    const sent = str(r.submitted) || queued.length ? Math.max(queued.length ? Math.max(...queued) : 0, +r.sent || next - 1) : 0;
    return { next, sent, queued, drafts: +r.drafts || 0, open: +r.open || 0, lastOpen: +r.lastOpen || 0, verdict: str(r.verdict) };
  }

  // stageCur keeps the stepper from going backwards: a ticket whose PRs are open stays at Ship and
  // one a round went to stays at Review while its agent implements the answer.
  function stageCur(ticket, cur) {
    const t = ticket || {}, status = str(t.status || t.column);
    if (['merged', 'done'].includes(status)) return cur;
    if (prsOf(t).length) return 'ship';
    if (roundsOf(t).sent > 0 && ['research', 'plan', 'implement', 'qa'].includes(cur) && !/^gate:/.test(str(t.next))) return 'review';
    return cur;
  }

  // roundNow is the ticket's newest round and its state as the chip reads it (reviewutil.latestRound):
  // with the agent while it works, stopped when its session died, else answered. Approve and Submit
  // review… read the same (changes.js's foot).
  // waits says the round is with the agent but waits on you: the workspace holds an open ask of yours
  // (the chip says "waits on you" and the foot why Approve waits, from this one reading).
  function roundNow(item) {
    const it = item || {}, r = roundsOf(it.ticket), status = statusOf(it);
    const withAgent = roundWorking(it) || ['research', 'implementing', 'verifying'].includes(status);
    const stopped = it.state === 'fail' || (it.step && it.step.tone === 'fail');
    const now = RV.latestRound({ ...r, agent: stopped ? 'stopped' : withAgent ? 'work' : 'idle' });
    return now ? { ...now, waits: !['done', 'answered', 'stopped'].includes(now.phase.id) && list(it.asks).some(isOpen), helpers: helpersOf(it) } : now;
  }

  // reviewNote is the stepper's note at Review: the round with the agent, the one you draft, or that
  // the hand-off is ready. Answered, it says how many of its own comments the agent left open (the
  // ticket's whole count is Comments').
  function reviewNote(item) {
    const it = item || {}, r = roundsOf(it.ticket), now = roundNow(it);
    if (!now) return 'ready for you';
    const { n, phase } = now;
    // a round held for the session's helpers says how many it waits for (bg-hold-approve)
    if (phase.id === 'queued' && now.helpers.length) return `${r.verdict === RV.VERDICT_APPROVED ? 'approved' : `round ${n} queued`} · goes once ${plural(now.helpers.length, 'helper')} finish${now.helpers.length === 1 ? 'es' : ''}`;
    if (phase.id === 'queued' || r.verdict === RV.VERDICT_APPROVED) return `round ${n} ${phase.word}`;
    // a round with the agent whose workspace holds an ask of yours waits on you, not on the agent
    if (phase.id !== 'done' && phase.id !== 'answered') return `round ${n} · ${now.waits ? 'waits on you' : phase.word}`;
    return `round ${n} ${RV.ROUND_PHASES.answered.word}${r.lastOpen ? ` · ${r.lastOpen} still open` : ''}`;
  }

  // allowed says a header primary acts on where the workspace stands: Approve only at Review with the
  // last round answered, nothing drafted or queued and no PR yet; the ship primaries only at Ship.
  function allowed(id, item, ctx) {
    const it = item || {}, cur = curOf(it);
    if (isFinished(it)) return false;
    if (id === 'approve') {
      const r = roundsOf(it.ticket), status = statusOf(it);
      return cur === 'review' && ['awaiting-review', 'in-review'].includes(status) && !roundWorking(it) && !helpersOf(it).length && !(ctx && ctx.sending) && !r.queued.length && !r.drafts && !prsOf(it.ticket).length;
    }
    if (id === 'merge-run' || id === 'push-fix' || id === 'reply-pr') return cur === 'ship';
    if (id === 'handoff-decide') return cur === 'review' || cur === 'qa';
    return true;
  }

  // askNext words an ask as the Next sentence: a hand-off's by the rounds (send the one drafted,
  // review what the last changed), any other by the primary that acts on it, else its title.
  function askNext(it, a, primary) {
    if (primary && primary.id !== ANSWER_ASK && primary.id !== 'approve' && str(primary.next)) return str(primary.next);
    if (a.kind === 'handoff' || a.kind === 'review') {
      const r = roundsOf(it.ticket);
      if (r.drafts) return `Send round ${r.next} to the agent`;
      if (primary && primary.id === 'approve') return 'Approve, or comment for another round';
      return r.sent ? `Review what round ${r.sent} changed` : REVIEW_HANDOFF.label;
    }
    return str(a.title) || 'Reply to the agent';
  }

  const sentence = text => str(text).replace(/^Next:\s*/i, '').replace(/^(You|Agent|Waiting|Stopped):\s*/i, '').replace(/^./, c => c.toUpperCase());

  function make(word, actor, tone, next, primary = '', count = 0) {
    return { word, actor, count, tone, next: sentence(next), primary: str(primary) };
  }

  // ROUND_ASKS are the asks a round going out answers: the hand-off to review and the drafts to send.
  const ROUND_ASKS = new Set(['handoff', 'review', 'qa', 'drafts']);
  // sendingNext words a round on its way: being sent (the click, before the server answers), then
  // picked up by the agent.
  const sendingNext = (it, s) => { const n = +s.round || roundsOf(it.ticket).sent || ''; return (s.optimistic ? `Sending round ${n}` : `Agent: picking up round ${n}`).trim(); };

  // stepOf is the step of item: ctx.candidates the header primaries that apply to it, in order
  // ({id, label, next, disabled}); ctx.sending {round} right after a round went out, until its agent
  // is seen working.
  function stepOf(item, ctx) {
    const it = item || {}, step = liveStep(it, ctx);
    // Parked wins (parking is what stops the agent): a parked workspace is never Stopped, Idle or
    // Blocked, only Parked, unless something of it is yours to do or its agent is at work again.
    if (!it.parked || step.actor === 'you' || step.tone === 'work') return step;
    const rest = restOf(it, ctx && ctx.now);
    return make(rest.word, 'none', 'idle', rest.why);
  }

  function liveStep(it, ctx) {
    const crew = it.crew || {}, step = ownStep(it, ctx);
    // A workspace is all its sessions (D40): one other than the agent's own that died mid-work stops
    // it, unless something there waits on you (an ask, or a live session at its prompt).
    if (!crew.stopped || step.actor === 'you' || step.tone === 'fail' || (crew.prompting && !isReview(it))) return step;
    const stopped = make('Stopped', 'none', 'fail', `${crew.stopped} stopped mid-work: open its terminal`);
    if (YIELDED.has(step)) YIELDED.set(stopped, YIELDED.get(step));
    return stopped;
  }

  // neverRan tells a ticket no agent session was ever started for: the board lists a ticket's live
  // sessions and the ledger's exited ones, and it has none of either (a group split off a stack, say).
  // It has no agent yet, which is no stop.
  // A ticket that has sent rounds has run, whatever its session list says now (Z7-03): with none
  // listed it has lost its session (lostSession), which is a stop, not "No agent yet".
  // A plain shell (agent "shell") opened in the workspace is no agent session (Z4-04).
  const noSessions = item => { const t = item && item.ticket; return !!t && Array.isArray(t.sessions) && !t.sessions.some(s => s && s.agent !== 'shell'); };
  const neverRan = item => noSessions(item) && !roundsOf(item.ticket).sent;
  const lostSession = item => noSessions(item) && !!roundsOf(item.ticket).sent;
  // cantResume is why a stopped ticket's Resume would be refused, as the server reads it before it is
  // pressed (the ticket's resumeCant, resumeWhy): {line, why}, line the restart dialog's words for it;
  // null while it can resume.
  const CANT_LINE = { 'no-session': 'no conversation', 'no-directory': 'directory gone' };
  const cantResume = item => { const t = (item && item.ticket) || {}, line = CANT_LINE[str(t.resumeCant)]; return line ? { line, why: str(t.resumeWhy) } : null; };
  // sessionGone tells the workspace's agent session is not running: never started, exited or dead.
  // The header's step, the send primary and the Agent head all read it (Z7-03: one state source).
  const sessionGone = item => { const c = (item && item.crew) || {}; return c.pending === 'exited' || c.pending === 'none' || !!c.gone || !!c.dead || (lostSession(item) && !c.session); };
  const NO_AGENT = 'No agent yet';

  function ownStep(item, ctx) {
    const it = item || {}, c = ctx || {}, crew = it.crew || {};
    const cands = list(c.candidates).filter(p => p && p.id && allowed(p.id, it, c));
    const cand = id => cands.find(p => p.id === id) || null;
    const pick = ids => { const p = list(ids).map(cand).find(Boolean); return p ? p.id : ''; };
    const open = list(it.asks).filter(a => isOpen(a) && !isStepAsk(a) && !endedTurn(it, a));
    const yielded = reviewerAsks(it, open, pick);
    const asks = open.filter(a => !yielded.includes(a));
    const done = step => { if (yielded.length) YIELDED.set(step, yielded); return step; };
    const mine = (word, next, primary) => make(word, 'you', asks.some(a => a.kind === 'blocked') ? 'wait' : 'you', next, primary, Math.max(1, asks.length));

    if (it.kind === 'review-request') return mine('Review', 'Start review', pick(['start-review']));
    const ran = RAN.has(statusOf(it));
    if (crew.pending === 'none' && !ran) return make('Idle', 'none', 'idle', 'Not started: pick repos, efforts and QA env', pick(['start']));
    // What a session still alive asks comes before the agent's own that stopped (D40).
    const deadNames = list(crew.deadSessions).map(str);
    const liveAsk = deadNames.length ? asks.find(a => REVIEWER_ASKS.has(a.kind) && a.session && !deadNames.includes(str(a.session))) || null : null;
    const asked = !!liveAsk || (!!crew.prompting && !isReview(it));
    const unstarted = crew.pending === 'exited' || crew.pending === 'none' || !!crew.gone || (lostSession(it) && !crew.session && !working(it));
    const ownDied = !!crew.dead || it.state === 'fail';
    if (neverRan(it) && crew.pending !== 'exited' && !ownDied && !crew.session && !working(it) && !asks.length && (ran || unstarted)) return make(NO_AGENT, 'none', 'idle', 'Start picks repos, efforts and QA env', pick(['start']));
    if (unstarted || (ownDied && !asked)) {
      if (crew.signIn) return make('Sign in', 'none', 'fail', 'Sign in again, then resume', pick(['signin-resume', 'resume']));
      // drafts waiting: the send resumes or starts the session with the round, one action (Z7-03)
      if (cand('send-round')) return make('Stopped', 'none', 'fail', `${cand('send-round').label}: the agent starts on it`, 'send-round');
      const again = pick(['resume', 'start']), cant = cantResume(it);
      return make('Stopped', 'none', 'fail', again === 'start' && cant ? `Can't resume, ${cant.line}: start a new session` : 'Resume the agent', again);
    }
    const paused = !!crew.paused && !working(it);
    if (paused && asks.every(a => SESSION_ASKS.has(a.kind))) return make('Paused', 'none', 'idle', 'Paused by you: Continue goes on from the step it paused at', pick(['stop-pending']));

    // A round on its way out comes before the asks it answers (the hand-off's, the drafts'): the
    // moment Send is clicked the step is the agent's, never the drafts just sent with a stale action.
    if (c.sending && asks.every(a => ROUND_ASKS.has(a.kind))) return make('Working', 'agent', 'work', sendingNext(it, c.sending));
    if (asks.length) {
      const a = liveAsk && ownDied ? liveAsk : asks[0];
      // a turn that ended asking nothing, on work that can merge: the ask stands, and it reads as the merge
      if (mergesNext(it, a, pick)) return mine(PRIMARY_WORD['merge-run'], str(cand('merge-run').label) || str(cand('merge-run').next), 'merge-run');
      const primary = pick(ASK_PRIMARY[a.kind]) || pick([ANSWER_ASK]);
      return mine(ASK_WORD[a.kind] || 'Answer', askNext(it, a, primary ? cand(primary) : null), primary);
    }

    if (isReview(it)) return done(reviewStep(it, { pick, cand }));
    if (working(it)) return make('Working', 'agent', 'work', crew.pausing ? 'Agent: pausing after this step' : queuedBehind(it) || `Agent: ${STEP_VERB[curOf(it)] || 'working'}`);
    if (isShipped(it) || it.state === 'done') return make('Done', 'none', 'done', statusOf(it) === 'done' ? 'Done' : 'Merged');

    const own = pick(BUILD_PRIMARIES);
    if (own) return mine(PRIMARY_WORD[own] || 'Review', str(cand(own).next) || str(cand(own).label), own);
    if (it.parked) return make('Idle', 'none', 'idle', restOf(it, c.now).text);
    if (it.waitingOn) return make(/dev env|queue/i.test(str(it.waitingOn)) ? 'Queue' : 'Blocked', 'others', 'wait', `Waiting on ${it.waitingOn}`);
    if (!it.ticket || !it.key) return make('Idle', 'none', 'idle', '');
    return buildStep(it, mine, pick);
  }

  // reviewerAsks are the reviewer's prompts that yield to the review's own step: its ended turn
  // always, any other prompt while the stage has a primary of its own (publish, approve, move drafts).
  function reviewerAsks(it, asks, pick) {
    if (it.kind !== 'review' || !it.review || it.review.loaded === false) return [];
    const own = pick(REVIEW_PRIMARIES[str(it.review.cur || it.reviewStage)]);
    // once your review is out (Published, Approved) a terminal merely "waiting" is not yours to answer:
    // the step is the author's; a question the reviewer really asks still shows
    const out = ['publish', 'approve'].includes(str(it.review.cur || it.reviewStage));
    return asks.filter(a => a.kind === 'turn' || (out && a.kind === 'waiting') || (own && REVIEWER_ASKS.has(a.kind)));
  }
  // yielded are the asks stepOf left out of step: the inventory drops them, so every count agrees.
  const yielded = step => YIELDED.get(step) || [];

  // queuedBehind says a round waits behind the agent's work: it goes by itself once the agent is idle,
  // which is what there is to know of it (never "stuck": reviews.go drops a round's old error then).
  function queuedBehind(it) {
    const q = curOf(it) === 'review' ? roundsOf(it.ticket).queued : [];
    return q.length ? `Round ${q[0]} goes when the agent is idle` : '';
  }

  // buildStep is a ticket with no ask, no agent at work and no primary of its own: yours at Review,
  // watching its PRs at Ship, else its agent sits idle.
  function buildStep(it, mine, pick) {
    const cur = curOf(it), prs = prsOf(it.ticket).length;
    if (cur === 'ship' && prs) return make('Watching', 'others', 'idle', `Waiting on CI and reviewers · ${plural(prs, 'PR')} open`);
    if (cur === 'review') {
      const r = roundsOf(it.ticket);
      if (r.queued.length) return make('Watching', 'agent', 'idle', `Round ${r.queued[0]} is queued for the agent`);
      return mine('Review', r.drafts ? `Send round ${r.next} to the agent` : r.sent ? `Review what round ${r.sent} changed` : REVIEW_HANDOFF.label, pick(['send-round', 'approve', ANSWER_ASK]));
    }
    if (AGENT_STAGES.has(cur) && statusOf(it) !== 'todo') return make('Idle', 'agent', 'idle', 'The agent is idle: message it to go on');
    return make('Idle', 'none', 'idle', statusOf(it) === 'todo' ? 'Not started' : '');
  }

  // reviewStep is a review space's step from what reviewflow read of it (item.review: {cur, next,
  // status, loaded, paused}).
  function reviewStep(it, { pick, cand }) {
    const rv = it.review || {}, next = rv.next || {}, cur = str(rv.cur || it.reviewStage);
    // a space reviewflow read no review of (the latest-main space, a PR space) has no author to wait on
    if (!it.review && it.kind !== 'review-request') return make('Idle', 'none', 'idle', '');
    if (rv.loaded === false) return make('Idle', 'none', 'idle', 'Reading the review…');
    if (working(it)) return make('Working', 'agent', 'work', str(next.actor === 'agent' ? next.text : 'Agent: reviewing'));
    if (rv.paused) return make('Paused', 'none', 'idle', 'Watching is paused: resume to read the PRs again', pick(['resume-watch']));
    // merged: yours to clean up when you like (a button, never an ask), unless the watcher does it alone
    if (rv.merged) return rv.cleansAlone ? make('Done', 'none', 'done', 'All PRs merged or closed: the watcher cleans this space up next')
      : make('Done', 'none', 'done', 'All PRs merged or closed: clean up when ready', pick(['review-cleanup']));
    // approved (D38): your approval of every PR still open, nothing pushed or asked of you since, is the
    // review's end state. Clean up is a button, never an ask; a push or a re-request reopens Re-review.
    // Drafts to move or publish always come first: an approval never hides them behind Done.
    const drafting = pick(DRAFT_PRIMARIES);
    if (rv.approved && cur === 'approve' && !drafting) return make('Done', 'none', 'done', 'Approved: clean up when ready', pick(['review-cleanup']));
    const own = drafting || pick(REVIEW_PRIMARIES[cur]);
    if (next.actor === 'you' || own) {
      const primary = own || pick([ANSWER_ASK]);
      return make('Review', 'you', 'you', (primary && primary !== ANSWER_ASK && str(cand(primary).next)) || str(next.text), primary, 1);
    }
    // the drafts you left out of the publish are a quiet offer while you wait, never an ask
    const kept = pick([PUBLISH_KEPT]);
    if (cur === 'approve') return make('Watching', 'others', 'idle', sentence(str(next.text)) || 'Watching the PRs until they merge', kept);
    return make('Watching', 'others', 'idle', str(next.text) || 'Waiting on the author', kept);
  }

  // knows says steputil places the primary id; one it does not know (a slice's own) shows by its
  // order, as before steps.
  const KNOWN = new Set([ANSWER_ASK, PUBLISH_KEPT, 'start', 'resume', 'signin-resume', 'stop-pending', 'resume-watch', ...BUILD_PRIMARIES, ...Object.keys(PRIMARY_WORD),
    ...Object.values(ASK_PRIMARY).flat(), ...Object.values(REVIEW_PRIMARIES).flat()]);
  const knows = id => KNOWN.has(id);

  // stateOfStep is the legacy one-word state (shellutil.STATES) of a step, for the marks drawn from
  // it (the rail's ring, the Tree's dot and chips): it follows the tone, so Watching is idle grey and
  // only a Blocked or Queue step is the yellow dashed wait.
  function stateOfStep(step, item) {
    const s = step || {};
    if (s.tone === 'wait' && s.actor === 'you') return 'waitYou';
    if (s.tone === 'you') return 'you';
    return TONES.includes(s.tone) ? s.tone : (item && item.state) || 'idle';
  }

  // nextText is the header's Next line of a step: "You: …" in orange only when you act.
  const nextOfStep = step => {
    const s = step || {}, lower = str(s.next).replace(/^./, ch => ch.toLowerCase());
    const text = !s.next ? '' : s.actor === 'you' ? `You: ${lower}` : s.actor === 'agent' && s.tone === 'work' ? `Agent: ${lower}` : s.next;
    if (s.tone === 'fail') return { actor: 'stopped', text: s.next ? `Stopped: ${lower}` : '' };
    // Watching is idle grey like its ring and its Tree word: only a real wait (Blocked, Queue) is yellow
    return { actor: s.actor === 'others' && s.tone !== 'wait' ? 'none' : s.actor || 'none', text };
  };

  // stepAsk is the ask of a step that is yours and has none: what Home lists for it.
  function stepAsk(item, step) {
    const it = item || {};
    return { id: `step:${it.path}`, workspace: it.path, key: str(it.key), kind: it.kind === 'review' || it.kind === 'review-request' ? 'review' : 'primary', title: step.next || step.word, detail: '',
      askedBy: '', since: str(it.since), ref: '', context: '', options: [], questions: [], explainer: '', state: 'open', session: '', delivery: 'message', holdsOthers: 0, source: STEP_ASK };
  }

  // fallback is the step of an item no inventory computed one for (an older build's item).
  const fallback = item => (item && item.step) || stepOf(item, {});

  // stageWord is the one word for where a workspace's ticket is, as the header's lane says it:
  // the current stage's label (Research, Plan, Implement, QA, Review, Ship), Shipped once every
  // stage is done (Done for a review), '' with no stages. The Ticket pane and the palette print it too.
  function stageWord(item) {
    const it = item || {}, steps = list(it.stage && it.stage.steps), cur = steps.find(s => s.cur);
    if (cur) return str(cur.label);
    return steps.length && steps.every(s => s.done) ? (isReview(it) ? 'Done' : 'Shipped') : '';
  }

  // STATE_TABLE is the one table of the words of a workspace's state, [id, word, short word, tone]:
  // every surface that names a state reads it (bucketWord), so one word means one thing everywhere.
  // Blocked is a wait on others (a review, CI, someone else); where parked and quiet are counted
  // together the word is REST_WORDS.
  const STATE_TABLE = [['you', 'Needs you', 'You', 'you'], ['stopped', 'Stopped', 'Stopped', 'fail'], ['working', 'Working', 'Working', 'work'],
    ['waiting', 'Blocked', 'Blocked', 'wait'], ['idle', 'Idle', 'Idle', 'idle'], ['done', 'Done', 'Done', 'done'], ['parked', 'Parked', 'Parked', 'idle'], ['quiet', 'Quiet', 'Quiet', 'idle']];
  // bucketWord is a state's word from the table, its short one with short; '' for an unknown id.
  const bucketWord = (id, short = false) => { const row = STATE_TABLE.find(([k]) => k === id); return row ? row[short ? 2 : 1] : ''; };
  const toneOfState = id => (STATE_TABLE.find(([k]) => k === id) || [])[3] || 'idle';
  // BUCKETS are the states a workspace can be in, [id, name, tone], in the order every surface lists
  // them (D40): each workspace is in exactly one. Stopped is its own: never Needs you, never Idle.
  // The last holds the parked and the quiet together, so it is named REST_WORDS.
  const BUCKETS = ['you', 'stopped', 'working', 'waiting', 'idle', 'parked'].map(id => [id, id === 'parked' ? REST_WORDS : bucketWord(id), toneOfState(id)]);
  const LEGACY_STEPS = { you: { actor: 'you', tone: 'you' }, waitYou: { actor: 'you', tone: 'wait' }, fail: { tone: 'fail' }, work: { tone: 'work' }, wait: { tone: 'wait' }, done: { tone: 'done' } };

  // bucketOf is the one answer to "what state is this workspace in", from its aggregate step (an
  // item without one: its legacy state), for every surface (Home's state bar reads it through
  // homeutil.stateOf): stopped while its agent stopped and you did not park it, ask or no ask (Resume
  // is the action: nothing of it moves until then; needsYou still counts it), you while an ask of it
  // is open or its step is yours, then working, parked when you parked it (its card's lane: parking
  // is what stopped it), parked again for a hidden one, waiting (blocked on or watching others, however long), parked
  // for a done one or one the inventory set aside for its age (item.parked), else idle.
  const setAside = it => (it.card ? str(it.card.lane) === 'parked' : !!it.parked);
  function bucketOf(item) {
    const it = item || {}, s = it.step || LEGACY_STEPS[it.state] || {};
    if (s.tone === 'fail' && !it.agentWorking && !setAside(it)) return 'stopped';
    if (list(it.asks).some(isOpen) || s.actor === 'you') return 'you';
    if (s.tone === 'work' || it.agentWorking) return 'working';
    if (setAside(it)) return 'parked';
    if (it.hidden) return 'parked';
    if (s.tone === 'wait' || s.actor === 'others') return 'waiting';
    return s.tone === 'done' || it.parked ? 'parked' : 'idle';
  }

  // placeOf is the one place a workspace is in, for every view that puts it under one of
  // STATE_TABLE's ids: its bucket (bucketOf), and of those set aside, Parked when you parked it (its
  // card in the parked lane, or no card and parked) or it is hidden, Done when it is finished, Quiet
  // when it rests on its own (restOf), else Parked. Home's states are the same with Parked and Quiet
  // as one (homeutil.stateOf).
  function placeOf(item, now = Date.now()) {
    const it = item || {}, b = bucketOf(it);
    if (b !== 'parked') return b;
    if (setAside(it) || it.hidden) return 'parked';
    if (it.step ? it.step.tone === 'done' : it.state === 'done') return 'done';
    return (restOf(it, now) || {}).kind === 'quiet' ? 'quiet' : 'parked';
  }

  // needsYou says a workspace is one of those the badge counts: it is yours to act on, or its agent
  // stopped with an ask open (Stopped is its bucket; the ask still waits on you).
  const needsYou = item => { const b = bucketOf(item); return b === 'you' || (b === 'stopped' && list((item || {}).asks).some(isOpen)); };

  // buckets sorts the workspaces (archived ones left out) into BUCKETS, each list in the order
  // given: {you, stopped, working, waiting, idle, parked, loose (the open asks of no workspace),
  // counts ({you: its workspaces and the loose asks, …}), asks (the open asks), line (bucketLine)}.
  function buckets(items, asks) {
    const out = Object.fromEntries(BUCKETS.map(([id]) => [id, []]));
    for (const it of list(items)) if (it && !it.archived) out[bucketOf(it)].push(it);
    const open = list(asks).filter(isOpen), loose = open.filter(a => !a.workspace);
    const n = Object.fromEntries(BUCKETS.map(([id]) => [id, out[id].length + (id === 'you' ? loose.length : 0)]));
    return { ...out, loose, counts: n, asks: open.length, line: bucketLine(n) };
  }

  // dedupeAsks are the open asks, each question once: a gate the dashboard derived is dropped while
  // the server lists the question it stands for (an ask of the same workspace or ticket that its
  // planner raised), and so is a finished turn of a workspace whose work is merged (isShipped). The inventory
  // lists its asks through it, so every row, badge and count reads the same list.
  const DECISION_KINDS = new Set(['decision', 'gate', 'question', 'poll']);
  function dedupeAsks(asks, items) {
    const open = list(asks).filter(isOpen);
    const place = a => str(a.workspace) || 'key:' + str(a.key);
    const real = new Set(open.filter(a => a.source === 'asks' && DECISION_KINDS.has(str(a.kind))).map(place));
    const merged = new Set(list(items).filter(it => isShipped(it) || (it && it.step && it.step.tone === 'done')).map(it => it.path));
    const derived = a => str(a.id).startsWith('derived:');
    return open.filter(a => !(a.kind === 'gate' && derived(a) && real.has(place(a))) && !(a.kind === 'turn' && a.source !== 'asks' && merged.has(str(a.workspace))));
  }

  // askTier ranks an ask by what it blocks: 0 an agent stopped on you (its question, its gate, its
  // hand-off: nothing moves until you act), 1 people waiting on you (a reviewer's threads, a review
  // asked of you), 2 wrap-ups (a PR that can merge, work to clean up).
  const PEOPLE_KINDS = new Set(['answer', 'review', 'rereview', 'conflict', 'ci', 'inbox', 'comment']);
  const WRAP_KINDS = new Set(['merge', 'cleanup']);
  const askTier = ask => { const kind = str((ask || {}).kind); return WRAP_KINDS.has(kind) ? 2 : PEOPLE_KINDS.has(kind) ? 1 : 0; };
  // askRests says an ask is a session's turn that merely ended: its last message asks nothing.
  const askRests = ask => { const a = ask || {}; return str(a.kind) === 'turn' && a.source !== 'asks' && !questionOf(a.message); };
  // askOrder is the one order of a workspace's asks, for every surface that leads with one (the
  // inventory's item.asks, so the header, the hover card and ⌘J; Home's rows): a turn that merely
  // ended last, then by what it blocks (askTier), one that holds others first, then the oldest, an
  // undated one after the dated, then by id.
  const askedAt = a => { const t = Date.parse(str(a.since)); return Number.isFinite(t) ? t : 0; };
  const holdsOthers = a => (+a.holdsOthers || 0) > 0;
  function askOrder(x, y) {
    const a = x || {}, b = y || {};
    return (askRests(a) - askRests(b)) || (askTier(a) - askTier(b)) || (holdsOthers(b) - holdsOthers(a))
      || (!askedAt(a) - !askedAt(b)) || (askedAt(a) - askedAt(b)) || str(a.id).localeCompare(str(b.id));
  }

  // needing is the one count of what needs you, for the anvil's badge, Home's Needs you and their
  // tooltip: n, the places with an open ask (a workspace, however many asks it has; an ask outside
  // any workspace is its own place), asks, the asks in them, and tip, both in words.
  function needing(asks, items) {
    const open = dedupeAsks(asks, items), count = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
    const workspaces = new Set(open.map(a => str(a.workspace)).filter(Boolean)).size, loose = open.filter(a => !a.workspace).length;
    const tip = !open.length ? 'Nothing needs you'
      : [workspaces ? `${count(open.length - loose, 'ask')} in ${count(workspaces, 'workspace')}` : '', loose ? `${count(loose, 'ask')} not in a workspace` : ''].filter(Boolean).join(' · ');
    return { n: workspaces + loose, asks: open.length, workspaces, loose, tip };
  }

  // bucketLine says the buckets that matter in one line: "3 need you · 2 stopped · 2 working".
  function bucketLine(n) {
    const c = n || {}, total = BUCKETS.reduce((sum, [id]) => sum + (+c[id] || 0), 0);
    const said = [c.you ? `${c.you} need${c.you === 1 ? 's' : ''} you` : '', c.stopped ? `${c.stopped} stopped` : '', c.working ? `${c.working} working` : ''].filter(Boolean).join(' · ');
    return said || (total ? 'Nothing needs you' : 'No workspaces yet');
  }

  // One label per action, whatever shows it (the header, Home, Needs you, the hover card, the Board,
  // ⌘J). REVIEW_HANDOFF is the one action of a ready hand-off: it opens the hand-off beside the
  // change, its first file open for review. askLabel is the button of an ask by its kind.
  const REVIEW_HANDOFF = { label: 'Review hand-off', consequence: 'Opens the hand-off beside the change, its first file open for review' };
  const ASK_LABELS = {
    question: 'Reply…', waiting: 'Reply…', turn: 'Reply…', poll: 'Reply…', decision: 'Decide…', gate: 'Decide…', drafts: 'Review drafts', merge: 'Merge PR…',
    handoff: REVIEW_HANDOFF.label, review: REVIEW_HANDOFF.label, qa: REVIEW_HANDOFF.label, signin: 'Sign in',
    'devenv-turn': 'Take the dev env', 'round-error': 'Open rounds', blocked: 'Unblock', inbox: 'Open PR',
  };
  const askLabel = (ask, fallback = 'Open workspace') => ASK_LABELS[str((ask || {}).kind)] || fallback;

  // askSpot is where an ask is answered inside its workspace: the agent's terminal for what its
  // session asks (a decision too when the plan holds none of its questions), the plan for a decision, the hand-off for a review, the PRs of a review space or of a PR ask, the
  // Comments, Sandbox or Rounds pane for drafts, a sign-in or a stuck round, the ask's own act, else the workspace as it is.
  const COMPOSER_ASKS = new Set(['question', 'waiting', 'turn', 'poll']);
  // PR_ASKS are about a PR of the workspace (merge it, answer its threads, its conflict, its checks):
  // they land on its PRs pane, never on GitHub.
  const PR_ASKS = new Set(['merge', 'answer', 'conflict', 'ci', 'comment']);
  // inPlan says a decision or a gate is answered in the plan: while the plan of its workspace holds an
  // open decision (item.planOpen > 0, which plan.js counts), else at the agent's prompt (D41). While
  // the plan is not read (planOpen unset), a decision with questions, options or a ref goes there.
  const inPlan = (a, item) => {
    const n = item ? item.planOpen : undefined;
    if (typeof n === 'number') return n > 0;
    return list(a.questions).length > 0 || list(a.options).length > 0 || !!str(a.ref);
  };
  const atTerminal = (ask, item) => !!ask && askSpot(ask, item) === 'compose' && !str(ask.ref) && !/^handoff:/.test(str(ask.id));
  // askWords is what a session's ask says on the chip: the first line of what it asks, never the
  // session's name.
  function askWords(ask) {
    const a = ask || {}, line = str(a.detail).split('\n').map(l => l.trim()).find(Boolean) || '';
    return line || 'the agent asks in its terminal';
  }
  // derivedTitle is the title of an ask made from a queue row (inventory.js): the row's verb, but for
  // a session of no ticket its whole sentence (text), as the verb names such a session by a name
  // cut to fit a row. The page cuts a title to the room it has; nothing here does.
  const derivedTitle = row => { const a = row || {}; return (!str(a.key) && str(a.text)) || str(a.verb) || str(a.text) || str(a.detail); };
  // askAsked is what a session at its prompt asks, whole, for the header: the question of its last
  // message (ask.message, a block at a time as questionOf reads it), else that message on one line,
  // else askWords: a question that wraps over lines stays whole, and a list above it is not read as
  // its opening words.
  // Nothing here cuts by length: the page cuts it to the room it has.
  function askAsked(ask) {
    const blocks = blocksOf((ask || {}).message);
    if (!blocks.length) return { text: askWords(ask), whole: '' };
    const whole = blocks.join(' ').replace(/\s+/g, ' ');
    const text = blocks.map(lastQuestion).filter(Boolean).pop() || whole;
    return { text, whole: whole !== text ? whole : '' };
  }
  // mergesNext says an ask is a turn that ended asking nothing on a ticket whose PRs can merge (the
  // PRs pane offers its merge): what is left is the merge, so the ask reads as it and lands on the PRs.
  const mergesNext = (it, a, pick) => askRests(a) && !isReview(it) && !!pick(['merge-run']);
  function askSpot(ask, item) {
    const a = ask || {}, it = item || {}, kind = str(a.kind);
    if (askRests(a) && it.step && it.step.primary === 'merge-run') return 'prs';
    if (COMPOSER_ASKS.has(kind)) return 'compose';
    if (kind === 'gate' || kind === 'decision') return inPlan(a, it) ? 'plan' : 'compose';
    if (it.kind === 'review' || it.kind === 'review-request' || PR_ASKS.has(kind)) return 'prs';
    if (kind === 'handoff' || kind === 'review' || kind === 'qa') return 'handoff';
    if (kind === 'drafts') return 'comments';
    if (kind === 'signin') return 'env';
    if (kind === 'round-error') return 'rounds';
    if (a.source === 'step' || kind === 'primary') return it.step && it.step.actor === 'you' && curOf(it) === 'review' ? 'handoff' : 'workspace';
    return a.act && a.act.id && a.act.id !== 'open' && typeof a.act.run === 'function' ? 'act' : 'workspace';
  }

  return { isShipped, endedTurn, lastQuestion, blocksOf, questionOf, askTier, askRests, askOrder, STATE_TABLE, bucketWord, restOf, REST_WORDS, restName, isParked, isQuiet, NO_AGENT, neverRan, sessionGone, REVIEW_HANDOFF, ASK_LABELS, askLabel, askSpot, atTerminal, askWords, askAsked, derivedTitle, WORDS, ACTORS, TONES, STEP_ASK, ANSWER_ASK, ASK_WORD, stepOf, roundsOf, stageCur, reviewNote, roundNow, allowed, agentWorkingOf, helpersOf, blockersOf, agentIdleOf, AGENT_SELF, cantResume, stateOfStep, nextOfStep, yielded, stepAsk, isStepAsk, fallback, stageWord, BUCKETS, bucketOf, placeOf, needsYou, buckets, bucketLine, dedupeAsks, needing, sentence, knows };
})();

if (typeof module !== 'undefined') module.exports = steputil;
