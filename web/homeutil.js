'use strict';
// homeutil.js: pure helpers of Home (home.js), the control room. The one classifier of a workspace's
// state (stateOf, glance, counts: Home's state bar, the Board's line and the anvil's card read it),
// the Needs you rows (one row model: a workspace's asks grouped, ranked by what they block, each with
// its real sentence, its one verb and where it lands), the wait-age scale, the PR pips, the fleet's
// stage lanes, the merge ladder and the shipped-per-day trend. No DOM, so the node tests load it; the
// browser sees it as the global homeutil.

const homeutil = (() => {
  const ST = typeof steputil !== 'undefined' ? steputil : require('./steputil.js');
  const PU = typeof paneutil !== 'undefined' ? paneutil : require('./paneutil.js');
  const list = v => (Array.isArray(v) ? v : []);
  const obj = v => (v && typeof v === 'object' ? v : {});
  const str = v => (v == null ? '' : String(v));
  const ms = v => { const t = Date.parse(str(v)); return Number.isFinite(t) ? t : 0; };
  const oneLine = v => str(v).replace(/\s+/g, ' ').trim();
  const lower = v => str(v).replace(/^./, c => c.toLowerCase());
  const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;
  const HOUR = 3600000, DAY = 24 * HOUR;
  const PARK_DAYS = 7;
  const GLYPHS = ['①', '②', '③', '④', '⑤', '⑥', '⑦', '⑧', '⑨'];
  const isOpen = a => !!a && (a.state == null || a.state === 'open');

  // ---------------------------------------------------------------- state: the one classifier

  // STATES in the order the state bar draws them. Stopped is its own state and comes first; Watching
  // (PRs out with CI and reviewers) is waiting on others; done is merged or approved work to clean up.
  const STATES = ['stopped', 'you', 'agent', 'others', 'idle', 'done', 'parked'];
  // STATE_WORDS are the bar's words, the short ones of steputil's one table (You, Working, Blocked…);
  // the last segment, holding the parked and the quiet together, is REST_WORDS.
  const BUCKET_OF_STATE = { stopped: 'stopped', you: 'you', agent: 'working', others: 'waiting', idle: 'idle', done: 'done' };
  const STATE_WORDS = Object.fromEntries(STATES.map(id => [id, id === 'parked' ? ST.REST_WORDS : ST.bucketWord(BUCKET_OF_STATE[id], true)]));
  const STATE_TONE = { stopped: 'fail', you: 'you', agent: 'work', others: 'wait', idle: 'idle', done: 'done', parked: 'idle' };
  const STATE_TIPS = {
    stopped: 'the agent stopped or never started, and only you can resume it',
    you: 'an ask waits for you',
    agent: 'an agent is working, nothing for you',
    others: 'waiting on CI, reviewers, an author or a queue',
    idle: 'nobody acts on it',
    done: 'merged or approved, to clean up when you like',
    parked: `parked by you, or quiet: nothing moved for over ${PARK_DAYS} days`,
  };

  const isFailed = item => { const it = item || {}; return it.step ? it.step.tone === 'fail' : it.state === 'fail'; };
  // A hidden workspace still shows while an ask of it waits for you.
  const shownItem = it => !!it && !it.archived && (!it.hidden || list(it.asks).some(isOpen));
  // inFleet are the workspaces Home counts and draws: the ones with a build stage. A review space
  // and a project folder have none; their asks still get a row. The bar, the fleet and every count
  // read this one set, so a segment never counts what the fleet does not show.
  const OFF_FLEET = new Set(['review', 'review-request', 'project']);
  const inFleet = it => shownItem(it) && !OFF_FLEET.has(str(it.kind));
  // offFleet says what Home's bar leaves out, in words: the review spaces and project folders that
  // ⌥Tab and ⌘J count among the workspaces by state. {n, words, tip}; n 0 when there is none.
  function offFleet(items) {
    const off = list(items).filter(it => shownItem(it) && OFF_FLEET.has(str(it.kind)));
    // an ask space comes in as a review (shellutil.inventoryOf); its card still says which it is
    const what = it => (str(it.kind) === 'project' ? 'project' : ['main', 'pr'].includes(str(it.card && it.card.kind)) ? str(it.card.kind) : 'review');
    const n = kind => off.filter(it => what(it) === kind).length, some = (k, one, many = one + 's') => (k ? `${k} ${k === 1 ? one : many}` : '');
    const words = [some(n('review'), 'review space'), some(n('pr'), 'PR space'), n('main') > 1 ? `${n('main')} main spaces` : n('main') ? 'main' : '', some(n('project'), 'project')].filter(Boolean).join(' · ');
    const one = off.length === 1;
    return { n: off.length, words, tip: off.length ? `The bar and the fleet count the workspaces with a build stage. ${one ? 'This one has' : 'These have'} none, so ${one ? 'it is' : 'they are'} not in the bar unless ${one ? 'it asks' : 'they ask'} you something.` : '' };
  }

  // stateOf is the state of one workspace in Home's words: its one place (steputil.placeOf, which the
  // rail, ⌘J, ⌥Tab, the Map and the Tree read too), with Parked and Quiet as one, so Home counts what
  // they count, done (merged or approved, to clean up) apart.
  const PLACE_STATE = { you: 'you', stopped: 'stopped', working: 'agent', waiting: 'others', idle: 'idle', done: 'done', parked: 'parked', quiet: 'parked' };
  const stateOf = (item, now) => PLACE_STATE[ST.placeOf(item || {}, now)] || 'parked';

  // glance groups the workspaces shown by state: {stopped, you, agent, others, idle, done, parked},
  // each by the place the one count (placesOf) gives it.
  function glance(items, opts) {
    const out = Object.fromEntries(STATES.map(s => [s, []])), { of } = placesOf(items, [], opts);
    for (const it of list(items).filter(inFleet)) out[PLACE_STATE[of.get(it.path)] || 'parked'].push(it);
    return out;
  }

  // counts are glance's numbers with the open asks: what every surface counts. working are the
  // workspaces whose agent runs now, whatever their state (one at work beside an ask of yours).
  function counts(items, asks, opts) {
    const g = glance(items, opts), open = list(asks).filter(isOpen);
    return { ...Object.fromEntries(STATES.map(s => [s, g[s].length])), total: STATES.reduce((n, s) => n + g[s].length, 0),
      working: list(items).filter(it => inFleet(it) && (it.agentWorking || stateOf(it, opts && opts.now) === 'agent')).length,
      asks: open.length, loose: open.filter(a => !a.workspace).length, workspaces: new Set(open.map(a => a.workspace).filter(Boolean)).size };
  }

  // segments are the state bar's: every state with its count; a zero one collapses to its label.
  // You also counts the Needs you places outside the fleet (opts.loose: summary's outsideOf): each
  // is a row of its own, and the badge counts it.
  function segments(items, opts) {
    const g = glance(items, opts), loose = Math.max(0, +(opts && opts.loose) || 0);
    return STATES.map(id => {
      const n = g[id].length + (id === 'you' ? loose : 0), click = n ? ' Click shows only these.' : '';
      if (id !== 'parked') return { id, label: STATE_WORDS[id], tone: STATE_TONE[id], n, tip: `${STATE_WORDS[id]} · ${n}: ${STATE_TIPS[id]}${id === 'you' && loose ? `, ${loose} of them outside the fleet` : ''}.${click}` };
      // the last segment holds the parked and the quiet: it says the one it holds, both when it holds both
      const rest = restCounts(g.parked, opts && opts.now), label = restLabel(rest);
      return { id, label, tone: STATE_TONE[id], n, rest, tip: `${label} · ${n}: ${restTip(rest)}.${click}` };
    });
  }
  // restCounts tells the resting workspaces apart (steputil.restOf): {parked, quiet}; a hidden or done
  // one that rests here with no answer of restOf counts as parked.
  const restCounts = (items, now) => {
    const kinds = list(items).map(it => (ST.restOf(it, now) || { kind: 'parked' }).kind);
    return { parked: kinds.filter(k => k !== 'quiet').length, quiet: kinds.filter(k => k === 'quiet').length };
  };
  const restLabel = r => (r.parked && !r.quiet ? 'Parked' : r.quiet && !r.parked ? 'Quiet' : ST.REST_WORDS);
  const restTip = r => (r.parked && !r.quiet ? 'parked by you; nothing runs until you take it up again'
    : r.quiet && !r.parked ? `nothing moved for over ${PARK_DAYS} days and nobody waits`
      : r.parked ? `${r.parked} parked by you, ${r.quiet} quiet (nothing moved for over ${PARK_DAYS} days)` : STATE_TIPS.parked);
  // restWords say what rests, for the line under the filter and the fleet's head: "2 parked",
  // "3 quiet", "2 parked · 3 quiet".
  const restWords = r => [r.parked ? `${r.parked} parked` : '', r.quiet ? `${r.quiet} quiet` : ''].filter(Boolean).join(' · ');

  // outsideOf are the Needs you places outside the fleet: an ask of no workspace (each its own place)
  // and a workspace the fleet does not hold (a review space, a project folder) with an open ask.
  function outsideOf(asks, items) {
    const byPath = new Map(list(items).filter(Boolean).map(it => [it.path, it]));
    const places = new Set();
    for (const a of dedupe(asks, items)) {
      const it = a.workspace ? byPath.get(a.workspace) : null;
      if (!it) places.add('loose:' + str(a.id));
      else if (!inFleet(it)) places.add(it.path);
    }
    return [...places];
  }

  // placesOf is the one count of the workspaces by state, for every surface that counts them: Home's
  // bar and the ⌥Tab Home tile (glance, segments, summary), the Tree's chips and the Map's
  // (overviewutil.countedChips). {of: path → the place it counts under (steputil.placeOf: you,
  // stopped, working, waiting, idle, done, parked or quiet), n: each place's count, You with the open
  // asks of no workspace, loose: those asks, outside: every Needs you place off the fleet}. The fleet
  // (inFleet) counts by its place; a workspace off it (a review space, the main folder, a project:
  // offFleet) only under You while an ask of it waits (outsideOf), and nowhere else.
  const PLACES = ['you', 'stopped', 'working', 'waiting', 'idle', 'done', 'parked', 'quiet'];
  function placesOf(items, asks, { now = Date.now() } = {}) {
    const of = new Map(), outside = outsideOf(asks, items);
    for (const it of list(items).filter(inFleet)) of.set(it.path, ST.placeOf(it, now));
    for (const p of outside) if (!p.startsWith('loose:')) of.set(p, 'you');
    const loose = outside.filter(p => p.startsWith('loose:')).length, n = Object.fromEntries(PLACES.map(p => [p, 0]));
    for (const p of of.values()) n[p]++;
    n.you += loose;
    return { of, n, loose, outside: outside.length };
  }

  // summary is the workspaces by state as a row of numbers, for every surface that prints one (Home's
  // bar, the ⌥Tab Home tile and its title): {segments, line, off, total}. The fleet by Home's states,
  // You with every Needs you place outside the fleet, the line that says what matters
  // ("3 need you · 2 stopped · 2 working") and what the bar leaves out, in words (offFleet): all of
  // it the one count's (placesOf).
  function summary(items, asks, opts) {
    const segs = segments(items, { ...opts, loose: placesOf(items, asks, opts).outside });
    const n = Object.fromEntries(segs.map(x => [x.id, x.n]));
    const line = ST.bucketLine({ you: n.you, stopped: n.stopped, working: n.agent, waiting: n.others, idle: n.idle, parked: n.done + n.parked });
    return { segments: segs, line, off: offFleet(items), total: segs.reduce((sum, x) => sum + x.n, 0) };
  }

  // ---------------------------------------------------------------- ages and the wait scale

  // ageWords is a bare wait age in the chips' one form (chiputil.age): now, 8m, 36h, 2d; floored.
  const CU = () => (typeof chiputil !== 'undefined' ? chiputil : require('./chiputil.js'));
  const ageWords = (since, now = Date.now()) => (ms(since) ? CU().age(ms(since), now) : '');

  // waitBar is a wait on the scale every row shares: logarithmic up to WAIT_CAP, where it breaks
  // (over), so the first hours read apart (20 m, 1 h and 4 h are a twelfth, a fifth and two fifths
  // of the bar) and one old PR does not flatten the rest. tone: fresh under 4 h, aging under a day,
  // then old.
  const WAIT_CAP = 48 * HOUR;
  function waitBar(since, now = Date.now()) {
    const t = ms(since);
    if (!t) return { frac: 0, over: false, tone: 'none', words: '' };
    const waited = Math.max(0, now - t);
    return { frac: Math.min(1, Math.log1p(waited / HOUR) / Math.log1p(WAIT_CAP / HOUR)), over: waited > WAIT_CAP, tone: waited < 4 * HOUR ? 'fresh' : waited < DAY ? 'aging' : 'old', words: ageWords(since, now) };
  }

  // ---------------------------------------------------------------- an ask's options and target

  // contextOf is an ask's context line: its own, else its ref, who asked and its detail (a gate's
  // detail is its topics, listed apart by topicsOf).
  function contextOf(ask) {
    const a = ask || {};
    if (str(a.context)) return str(a.context);
    return [a.ref, a.askedBy, a.kind === 'gate' ? '' : a.detail].map(str).filter(Boolean).filter((v, i, all) => all.indexOf(v) === i).join(' · ');
  }

  // topicsOf are the questions a gate asks: its questions' texts, else the topics its detail names.
  function topicsOf(ask) {
    const a = ask || {};
    if (a.kind !== 'gate') return [];
    const qs = list(a.questions).map(q => str(q && q.text)).filter(Boolean);
    return qs.length ? qs : str(a.detail).split(/\s+·\s+/).map(t => t.trim()).filter(Boolean);
  }

  const liveSession = s => !!s && s.state !== 'exited' && s.state !== 'dead';
  const sessionIds = s => [s.id, s.name, s.tmux && s.tmux.session].map(str).filter(Boolean);
  // sessionOf is the dashboard's session an ask names (by its id, its name or its tmux session).
  function sessionOf(ask, sessions) {
    const a = ask || {}, ids = [a.session, a.tmux].map(str).filter(Boolean);
    return (ids.length && list(sessions).find(s => s && sessionIds(s).some(id => ids.includes(id)))) || null;
  }

  // targetOf is who would receive a reply to an ask: the session it names, else a live session of its
  // ticket, else the conversation of the ticket whose agent raised it (a server ask, which the server
  // resumes), else a merge run's own run; null when nothing would, so no Reply is offered.
  function targetOf(ask, sessions) {
    const a = ask || {};
    const key = str(a.key);
    if (str(a.id).startsWith('merge:')) return { session: '', agent: 'merge run', where: key, words: `the ${key} merge run` };
    const named = str(a.tmux) || str(a.session);
    const live = list(sessions).filter(liveSession);
    const s = (named && live.find(x => sessionIds(x).includes(named))) || (key && live.find(x => str(x.ticket) === key)) || null;
    if (!s && !named) return a.source === 'asks' && key ? { session: '', agent: 'claude', where: key, words: `the ${key} agent` } : null;
    const where = (s && (str(s.tmux && s.tmux.session) || str(s.name))) || named;
    const agent = str(s && s.agent) || 'claude';
    return { session: where, agent, where, words: `the ${key || where} agent` };
  }

  // canStart says a ticket's session can be started from an ask: the ticket is on the board, not
  // finished, and no session of it runs. startWhy says why not: null for a ticket not on the board
  // (no Start to offer), else '' when it can start, or why it cannot (w127d2).
  // startOf is how a ticket with no workspace and no live session starts: {label, where}. A session
  // of its that ended says so, and the button starts it again.
  function startOf(key, sessions) {
    const tried = list(sessions).some(s => s && str(s.ticket) === str(key) && !liveSession(s));
    return tried ? { label: 'Start again…', where: 'its last session ended before a workspace was made' } : { label: 'Start session…', where: 'no workspace or session yet' };
  }

  function startWhy(ticket, sessions) {
    const t = ticket || {};
    if (!str(t.key)) return null;
    if (/^(merged|done)$/.test(str(t.status))) return 'The ticket is done';
    return list(sessions).some(s => liveSession(s) && str(s.ticket) === t.key) ? START_RUNNING : '';
  }
  const START_RUNNING = 'A session of this ticket is already running';
  const canStart = (ticket, sessions) => startWhy(ticket, sessions) === '';

  // agentWords names who receives an answer in a sentence: "the PROJ-12 agent", never a placeholder.
  const agentWords = (target, key = '') => (str(key) ? `the ${key} agent` : str(target && target.words) || 'its agent');

  // replyTo words where a reply goes: "Reply to the PROJ-12 agent · claude in PROJ-12".
  function replyTo(ask, target, name = '') {
    const t = target || {};
    const label = str((ask || {}).key) || str(name);
    const who = label ? `the ${label} agent` : agentWords(t);
    return `Reply to ${who}` + (t.where ? ` · ${t.agent || 'claude'} in ${t.where}` : '');
  }

  const escHTML = v => str(v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // composerHTML is the inline Reply composer of an open row: where it goes, the text, Send (⌘↵) and
  // Cancel (Esc), and what sending does. cls prefixes its classes.
  function composerHTML({ ask, target, name = '', draft = '', cls = 'hm' }) {
    const a = ask || {};
    const to = replyTo(a, target, name);
    return `<div class="${cls}-reply ask-composer" data-reply="${escHTML(a.id)}" role="group" aria-label="${escHTML(to)}">`
      + `<div class="ask-composer-to">${escHTML(to)}</div>`
      + `<textarea class="${cls}-reply-in" rows="3" placeholder="Your answer, in your words" aria-label="Your reply">${escHTML(draft)}</textarea>`
      + `<div class="ask-composer-acts"><button class="bp ask-composer-send" data-act="reply-send"${String(draft).trim() ? '' : ' disabled'} title="Send it to ${escHTML(target ? target.words : 'the agent')} (⌘↵)">Send <span class="kd">⌘↵</span></button>`
      + `<button class="btn-ghost ${cls}-b" data-act="reply-cancel" title="Close without sending (Esc)">Cancel <span class="kd">Esc</span></button>`
      + `<span class="ask-composer-cons">sends your message to the agent; nothing commits or pushes</span></div></div>`;
  }

  // ---------------------------------------------------------------- PR pips

  const PR_REF = /([A-Za-z0-9_.-]+)#(\d+)/;
  const prRef = url => { const m = /github\.com\/[^/]+\/([^/]+)\/pull\/(\d+)/.exec(str(url)); return m ? `${m[1]}#${m[2]}` : ''; };
  const CHECKS = { green: 'green', success: 'green', passing: 'green', pass: 'green', red: 'red', failure: 'red', failing: 'red', fail: 'red', running: 'running', pending: 'running' };
  const CHECK_WORDS = { green: 'checks green', red: 'checks failing', running: 'checks running', none: 'no checks' };
  const REVIEW_WORDS = { approved: 'approved', changes: 'changes requested', waiting: 'not approved yet', draft: 'draft', merged: 'merged' };
  const hasReason = (r, code) => list(r && r.reasons).some(x => x && x.code === code);

  // pipOf is one PR as its chip draws it: {ref, url, title, state, checks: green|red|running|none,
  // review: approved|changes|waiting|draft|merged, conflict, threads, who, key, since, tip}. repoPR is
  // the ticket's own record (url, state, ci), row its row of the inbox when it has one.
  function pipOf(repoPR, row) {
    const p = obj(repoPR), r = obj(row), url = str(r.url || p.url);
    const state = str(r.state || p.state || 'OPEN').toUpperCase();
    const checks = CHECKS[str(r.checks || p.ci).toLowerCase()] || 'none';
    const approved = r.approved === true || r.reviewDecision === 'APPROVED';
    const review = state === 'MERGED' ? 'merged' : r.draft ? 'draft' : approved ? 'approved' : r.reviewDecision === 'CHANGES_REQUESTED' || hasReason(r, 'changes-requested') ? 'changes' : 'waiting';
    const conflict = hasReason(r, 'conflict') || str(r.mergeState) === 'DIRTY';
    const un = list(r.reasons).find(x => x && x.code === 'unanswered');
    const threads = un ? +un.n || 1 : 0, who = un ? list(un.who).map(str).filter(Boolean) : [];
    const ref = prRef(url) || (p.number ? `#${p.number}` : '');
    const facts = [REVIEW_WORDS[review], state === 'MERGED' ? '' : CHECK_WORDS[checks], conflict ? 'conflict' : '', threads ? `${plural(threads, 'thread')} unanswered${who.length ? ' from ' + who.join(', ') : ''}` : ''].filter(Boolean);
    return { ref, url, title: oneLine(r.title), state: state === 'MERGED' ? 'merged' : state === 'CLOSED' ? 'closed' : 'open', checks, review, conflict, threads, who,
      key: str(r.ticket || r.titleKey), since: str(r.since || r.updatedAt), tip: `${ref}${r.title ? ' · ' + oneLine(r.title) : ''}: ${facts.join(' · ')}` };
  }

  const inboxRows = inbox => { const i = obj(inbox); return [...list(i.mine), ...list(i.requested), ...list(i.replied), ...list(i.quiet)].filter(r => r && r.url); };

  // prPips are a workspace's PRs as pips: its ticket's repos' PRs, each with its inbox row.
  function prPips(item, inbox) {
    const rows = new Map(inboxRows(inbox).map(r => [str(r.url), r]));
    return list(item && item.ticket && item.ticket.repos).filter(r => r && r.pr && r.pr.url).map(r => pipOf(r.pr, rows.get(str(r.pr.url))));
  }

  // askPips are the PRs an ask is about: those its title names among its workspace's, else, for a PR
  // ask, the ones its kind is about (ABOUT: the PRs with unanswered threads for an answer, the red
  // ones for CI, the conflicted, the ones that can merge), all of them when none tells; a loose ask's
  // own PR by its ref. So "Answer the comments on 4 PRs" lists four.
  const ABOUT = { answer: p => p.threads > 0, comment: p => p.threads > 0, ci: p => p.checks === 'red', conflict: p => !!p.conflict, merge: p => p.review === 'approved' && p.checks !== 'red' && !p.conflict };
  const PR_KINDS = new Set(['merge', 'answer', 'conflict', 'ci', 'rereview', 'review', 'inbox', 'comment']);
  function askPips(ask, item, inbox) {
    const a = ask || {}, title = str(a.title), mine = prPips(item, inbox);
    const told = [title, a.detail, a.context, a.ref].map(str).join(' ');
    const named = mine.filter(p => p.ref && told.includes(p.ref));
    if (named.length) return named;
    if (item) {
      if (!PR_KINDS.has(str(a.kind))) return [];
      const about = ABOUT[str(a.kind)] ? mine.filter(ABOUT[str(a.kind)]) : [];
      return about.length ? about : mine;
    }
    const m = PR_REF.exec(title);
    if (!m) return [];
    const row = inboxRows(inbox).find(r => prRef(r.url) === m[0]);
    return row ? [pipOf(null, row)] : [];
  }

  // ---------------------------------------------------------------- the row model

  // The verbs an ask's row carries, by the kind of ask, so the word names what you do. Merge: a PR
  // that can merge. Fix: a failed check, a conflict or a round that broke. Review: work handed to you
  // to read (a hand-off, a QA report, drafts, a PR to review). Answer: a question or a choice. Reply:
  // a session that finished its turn and asked nothing (rows sets it). Allow or deny: a session at a
  // permission prompt, which only its terminal answers, so the row goes there (H18).
  const ALLOW = 'Allow or deny';
  const VERBS = ['Answer', 'Reply', 'Review', 'Fix', 'Merge', ALLOW];
  const MERGE_TURN = 'Finished its turn: its PRs can merge';
  const REVIEW_KINDS = new Set(['handoff', 'review', 'rereview', 'qa', 'drafts', 'inbox', 'cleanup']);
  const FIX_KINDS = new Set(['ci', 'conflict', 'round-error']);
  // permits says whether an ask is a session waiting at a permission prompt: its session's detail, or
  // the ask's own title, says so.
  const permits = (ask, session) => { const s = obj(session); return /permission/i.test(oneLine(s.detail || s.waitingFor)) || /permission/i.test(str(ask && ask.title)); };
  function verbOf(ask, item, session) {
    const a = ask || {}, kind = str(a.kind);
    if (SESSION_KINDS.has(kind) && permits(a, session)) return ALLOW;
    if (kind === 'merge') return 'Merge';
    if (FIX_KINDS.has(kind)) return 'Fix';
    if (REVIEW_KINDS.has(kind)) return 'Review';
    if (ST.isStepAsk(a)) return str(item && item.step && item.step.word) === 'Review' ? 'Review' : 'Answer';
    return 'Answer';
  }

  // tierOf ranks an ask by what it blocks: 0 an agent stopped on you (its question, its gate, its
  // hand-off: nothing moves until you act), 1 people waiting on you (a reviewer's threads, a review
  // asked of you), 2 wrap-ups (a PR that can merge, work to clean up).
  const TIERS = ['Agents blocked on you', 'People waiting on you', 'Wrap-ups'];
  const tierOf = ST.askTier;

  // dedupe is the one list of open asks (steputil.dedupeAsks): a derived gate yields to the question it stands for.
  const dedupe = ST.dedupeAsks;

  // questionIn is the question of a longer text: its last sentence ending in a question mark, so a
  // row leads with what is asked, not with the preamble. '' when it asks nothing.
  const sentences = text => oneLine(text).split(/(?<=[.?!;])\s+/).map(p => p.trim()).filter(Boolean);
  // The rule is steputil's (questionOf: a block at a time), which the header's chip reads too.
  const questionIn = text => ST.questionOf(text);
  // clip shortens a text to n characters where a reader would: after its last whole sentence that
  // fits, else after its last whole word, with an ellipsis. Never mid-word.
  function clip(text, n = 140) {
    const t = oneLine(text);
    if (t.length <= n) return t;
    let fit = '';
    for (const p of sentences(t)) { if ((fit + ' ' + p).trim().length > n) break; fit = (fit + ' ' + p).trim(); }
    if (fit.length >= n / 3) return fit + ' …';
    const cut = t.slice(0, n - 1), at = cut.lastIndexOf(' ');
    return (at > n / 2 ? cut.slice(0, at) : cut).replace(/[\s,;:.]+$/, '') + '…';
  }
  const CLAMP = 160;
  const quoted = t => `“${clip(t, 60)}”`;

  const flatWords = v => oneLine(v).toLowerCase().replace(/[…."“”'\s]+$/g, '');
  const says = (hay, needle) => { const n = flatWords(needle); return !!n && flatWords(hay).includes(n); };
  // without takes part out of text, whatever its markdown, case or line breaks: found on the plain
  // one-line forms (a part clipped with … matches by what is left of it). Text with nothing taken
  // out comes back as it was, lines and all.
  function without(text, part) {
    const flat = oneLine(plainText(text)), cut = oneLine(plainText(part)).replace(/…$/, '').trim();
    const at = cut.length > 3 ? flat.toLowerCase().indexOf(cut.toLowerCase()) : -1;
    return at < 0 ? text : (flat.slice(0, at) + flat.slice(at + cut.length)).replace(/\s+([.,;:?!])/g, '$1').replace(/\s{2,}/g, ' ').trim();
  }
  // fold cuts a long text for the open row at the last sentence end before n characters: {head,
  // rest}; rest is '' for a text that fits, and More shows it.
  function fold(text, n = 700) {
    const t = str(text);
    if (t.length <= n) return { head: t, rest: '' };
    const cut = t.slice(0, n), ends = [...cut.matchAll(/[.?!](?=\s)|\n/g)].map(m => m.index + 1), at = ends.length && ends[ends.length - 1] > n / 3 ? ends[ends.length - 1] : cut.lastIndexOf(' ');
    return { head: t.slice(0, at).trimEnd(), rest: t.slice(at).trim() };
  }
  // plainText takes the markdown out of an agent's message: bullets, headings, quotes, links, code
  // ticks and emphasis. Lines stay lines.
  function plainText(text) {
    return str(text).replace(/\r/g, '').split('\n').map(l => l.replace(/^\s*(#{1,6}\s+|[-*+]\s+|>\s?)/, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/\*\*|__|~~|`+/g, '').replace(/(^|[\s(])[*_]([^*_\s][^*_]*)[*_](?=[\s).,;:!?]|$)/g, '$1$2').replace(/\s+-\s+(?=\S)/g, ', ').replace(/:,\s/g, ': ').replace(/[ \t]+/g, ' ').trim()).filter(Boolean).join('\n');
  }

  // sessionSentence says what a session at its prompt wants: the command it asks permission for or
  // the question it asked, in its own words (steputil.questionOf). When its last message asks nothing,
  // a session at an explicit prompt (kind waiting) still asks you, and one whose turn merely ended
  // says so (asks: false); either in a made sentence, never a cut tail of the message. The whole
  // message, its markdown taken out, is full, for the open row. Never "Reply to the session".
  function sessionSentence(ask, session, name = '') {
    const a = ask || {}, s = obj(session), tr = obj(s.transcript);
    const title = oneLine(tr.title) || oneLine(a.detail), said = oneLine(tr.lastMessage || tr.lastText), waits = oneLine(s.detail || s.waitingFor);
    if (permits(a, s)) {
      const what = waits.replace(/^(waiting\b:?\s*)?(for\s+)?(a\s+)?permission(\s+(prompt|request))?:?\s*/i, '');
      return { text: what ? `Wants permission: ${clip(what)}` : `Wants your permission to go on${title ? ' with ' + quoted(title) : ''}`, sub: what ? title : '' };
    }
    const plain = plainText(tr.lastMessage || tr.lastText), q = oneLine(plainText(questionIn(tr.lastMessage || tr.lastText)));
    if (q) return { text: clip(q, CLAMP), sub: title, asks: true, ...(oneLine(plain) !== q ? { full: plain } : {}) };
    const full = plain ? { full: plain } : {};
    // The title is quoted only when it adds something: not the row's own name, not the opening of
    // the message the open row prints right under it.
    const echo = !title || says(name, title) || says(title, name) || (!!said && flatWords(said).startsWith(flatWords(title.replace(/…$/, ''))));
    const on = echo ? '' : ` on ${quoted(title)}`;
    // a session that asks at an explicit prompt asks, whatever its message says; only a turn that ended waits for a reply
    if ((title || said) && a.kind === 'waiting') return { text: `Asks you a question${echo ? '' : ' in ' + quoted(title)}`, sub: '', asks: true, ...full };
    if (title || said) return { text: `Finished its turn${on} and waits for your reply`, sub: '', asks: false, ...full };
    if (oneLine(tr.lastPrompt) && a.kind !== 'waiting') return { text: `Waits for your reply after ${quoted(tr.lastPrompt)}`, sub: '', asks: false, ...full };
    return { text: a.kind === 'turn' ? 'Finished its turn and waits for your reply' : 'Waits for your answer', sub: '', asks: a.kind !== 'turn', ...full };
  }

  const SESSION_KINDS = new Set(['waiting', 'turn']);
  const isSessionAsk = a => SESSION_KINDS.has(str(a && a.kind)) && a.source !== 'asks';

  // sentenceOf is the one sentence of an ask's row, with the line under it when open: {text, sub}.
  // ctx: {session, pips}.
  function sentenceOf(ask, ctx) {
    const a = ask || {}, c = ctx || {}, kind = str(a.kind), title = oneLine(a.title), pips = list(c.pips);
    if (isSessionAsk(a)) return sessionSentence(a, c.session, c.name);
    if (kind === 'merge') {
      const p = pips[0];
      const facts = p ? [REVIEW_WORDS[p.review], CHECK_WORDS[p.checks], p.conflict ? 'conflict' : 'no conflicts'].join(' · ') : '';
      return { text: p && p.ref ? `${pips.map(x => x.ref).join(' and ')} can merge` : title, sub: facts || oneLine(a.detail) };
    }
    if (kind === 'gate') { const topics = topicsOf(a); return { text: topics.length ? `Gate: decide ${topics.join(', ')}` : title, sub: '' }; }
    if (kind === 'handoff') return { text: 'The hand-off is ready for your review', sub: oneLine(a.detail) };
    const q = questionIn(str(a.title));
    if (q && q.length < title.length) return { text: clip(q, CLAMP), sub: oneLine(a.detail) || oneLine(a.context), full: title };
    if (title.length > CLAMP) return { text: clip(title, CLAMP), sub: oneLine(a.detail) || oneLine(a.context), full: title };
    return { text: title, sub: oneLine(a.detail) || oneLine(a.context) };
  }

  // nameOf names a row: its workspace's key, else its ticket's; an ask with no workspace is named by
  // its PR or its session's title, never by an internal key or a tmux name.
  function nameOf(ask, item, session) {
    const a = ask || {}, it = item || null;
    if (it) return str(it.key) || str(it.name);
    if (str(a.key) && !str(a.key).startsWith('~')) return str(a.key);
    const m = PR_REF.exec(str(a.title));
    if (m) return m[0];
    const tr = obj(session && session.transcript);
    return clip(tr.title, 40) || str(a.askedBy).replace(/-\d+$/, '') || 'Session';
  }

  // SPOT_WORDS say where an ask's row lands, by steputil.askSpot: the tip of the row and its verb.
  const SPOT_WORDS = {
    compose: n => `Opens ${n} with the keyboard in its agent's composer`,
    plan: n => `Opens ${n}'s plan, where the decision is`,
    handoff: n => `Opens ${n}'s hand-off beside the change`,
    prs: n => `Opens ${n}'s PRs pane`,
    comments: n => `Opens ${n}'s draft comments`,
    env: n => `Opens ${n}'s Env pane, on the sign-in`,
    rounds: n => `Opens ${n}'s review rounds`,
    workspace: n => `Opens ${n}`,
  };
  function destOf(ask, item, name) {
    const a = ask || {};
    if (!a.workspace || !item) {
      if (isSessionAsk(a)) return `Attaches the terminal of ${name}`;
      const label = str(a.act && a.act.label);
      return label ? `${label.replace(/\s*↗$/, '') || 'Opens'} ${name}${/↗/.test(label) ? ' on GitHub: no workspace holds it' : ''}` : '';
    }
    if (item.kind === 'review-request') return `Opens the review request of ${name}`;
    const spot = ST.askSpot(a, item);
    return spot === 'act' ? `${str(a.act && a.act.label)} in ${name}` : (SPOT_WORDS[spot] || SPOT_WORDS.workspace)(name);
  }

  // stoppedRow is the row of a workspace whose agent stopped and that no ask stands for: why, and
  // where it was. Its verb is Resume: the row opens the workspace, whose header carries the button.
  // firstStep is the one card of a Home with no workspace: what Workbench does in a line, the one
  // step this setup can take and a second way in. f: the profile's features.
  function firstStep(features) {
    const f = obj(features);
    const primary = f.jira ? { act: 'jira', label: 'Start a ticket workspace…', tip: 'Pick a Jira ticket; an agent researches it and comes back with a plan' }
      : f.ticketTool ? { act: 'noticket', label: 'Start a ticket workspace…', tip: 'Describe the change in a sentence or two; an agent researches it and comes back with a plan' }
        : { act: 'connect', label: 'Set up ticket workspaces…', tip: 'Opens setup: a ticket workspace needs Jira or the ticket plugin' };
    return {
      title: 'No workspaces yet',
      line: 'Workbench gives each piece of work its own workspace, where an agent researches, plans and builds while you answer its questions here.',
      primary, secondary: { act: 'project', label: 'Open a folder…', tip: 'Add a project folder to browse and ask about its code' },
      third: { act: 'sample', label: 'Look at a sample workspace', tip: 'A ticket workspace to click through; nothing in it is real or reaches anyone' },
      steps: ['Research', 'Plan', 'Implement', 'QA', 'Review', 'Ship'],
    };
  }

  // stoppedWords is the one word set of a stopped workspace, the header chip's: {verb, text, start}.
  // Resume for an agent that stopped or died ("Agent stopped · during Review", the chip's words), Start session… where no
  // session is left to resume ("No agent session at Review"), Resume after signing in again. The
  // row, the fleet and the tooltip all read it, so they cannot disagree.
  const RESUME = 'Resume', START = 'Start session…';
  // VERB_ICONS is the icon (icons.js) a row's verb folds to where its word has no room (w130a), the
  // header chip's for the same act (chiputil.ACT_ICONS): an ask answered or replied to, a review, a fix,
  // a merge, a permission, a session started or resumed. verbIcon is a verb's, or the row's "go".
  const VERB_ICONS = { Answer: 'comment', Reply: 'comment', Review: 'eye', Fix: 'alert', Merge: 'merge', [ALLOW]: 'lock', [START]: 'play', [RESUME]: 'play' };
  const verbIcon = verb => VERB_ICONS[str(verb)] || 'chevron-right';
  function stoppedWords(item) {
    const it = item || {}, step = obj(it.step), primary = str(step.primary && step.primary.id ? step.primary.id : step.primary);
    const stage = list(it.stage && it.stage.steps).find(s => s.cur), at = stage ? str(stage.label) : '';
    const start = primary === 'start' || (primary !== 'resume' && /\bstart\b/i.test(str(step.next)));
    const cant = ST.cantResume(it);
    if (start && cant) return { verb: START, start: true, text: `Can't resume · ${cant.line}${at ? ' · during ' + at : ''}`, why: cant.why };
    if (start) return { verb: START, start: true, text: `No agent session${at ? ' at ' + at : ''}` };
    if (str(step.word) === 'Sign in') return { verb: RESUME, start: false, text: `Signed out${at ? ' · during ' + at : ''}: sign in again, then resume` };
    return { verb: RESUME, start: false, text: `Agent stopped${at ? ' · during ' + at : ''}` };
  }
  const stoppedVerb = item => stoppedWords(item).verb;

  function stoppedRow(item, now) {
    const it = item || {}, name = str(it.key) || str(it.name), w = stoppedWords(it);
    return { id: 'stopped:' + str(it.path), kind: 'stopped', verb: w.verb, tier: -1, holds: 0, since: str(it.since), name, path: str(it.path),
      text: w.text, sub: oneLine(it.title), tip: `Opens ${name}; its header's button ${w.start ? 'starts a new session' : 'resumes it'}${w.why ? `: ${w.why}` : ''}`, pips: [], wait: waitBar(it.since, now) };
  }

  // detailOf is what an open row prints, each fact once: {lead, body, sub, ctx}. lead is the row's
  // sentence, whole (a clipped one gives way to its full text). body is the rest of the message the
  // sentence was lifted from, without that sentence and without the decisions printed under it. sub
  // goes when the lead, the body or a decision already says it; ctx are the context parts nothing
  // above says, minus the names in drop (a workspace's session names).
  function detailOf(row, { context = [], decisions = [], drop = [] } = {}) {
    const r = row || {}, text = str(r.text), full = str(r.full), ds = list(decisions).map(str).filter(Boolean);
    const clipped = text.endsWith('…') && says(full, text.slice(0, -1));
    const lead = clipped ? full : text;
    let body = clipped || !full ? '' : without(full, text);
    for (const d of ds) body = without(body, d);
    body = body.split('\n').map(l => l.replace(/[ \t]+/g, ' ').trim()).filter(Boolean).join('\n').replace(/[\s;,:]+$/, m => (/[;,]/.test(m) ? '.' : ''));
    // what is left may be a cut copy of a decision printed under it ("2 decisions: The revie…")
    const rest = flatWords(body.replace(/^\d+ (decisions?|questions?):?\s*/i, '').replace(/…$/, ''));
    if (rest && ds.some(d => flatWords(plainText(d)).includes(rest))) body = '';
    if (body.replace(/[^A-Za-z0-9]+/g, '').length < 16 || /^\d+ (decisions?|questions?):?$/i.test(body)) body = '';
    const above = [lead, body, ...ds];
    const sub = str(r.sub) && !above.some(t => says(t, r.sub)) && !ds.some(d => says(r.sub, d)) ? str(r.sub) : '';
    const gone = new Set(list(drop).map(flatWords).filter(Boolean));
    const ctx = list(context).map(str).filter(Boolean).filter(part => !gone.has(flatWords(part)) && ![...above, sub].some(t => says(t, part)))
      .filter((v, i, all) => all.findIndex(x => flatWords(x) === flatWords(v)) === i);
    return { lead, body, sub, ctx };
  }

  // rows is Needs you: {groups, asks, stopped}. A group per workspace (an ask with none is its own),
  // each {id, path, name, state, tier, since, rows, more} with its rows ranked; the groups ranked by
  // what they block (stopped agents, agents blocked on you, people waiting, wrap-ups), the dev env's
  // holder first of its tier, then the longest wait. A row is {id, ask, kind, verb, tier, since, name,
  // path, text, sub, tip, pips, wait}. asks counts the rows that are asks (CB.asks, deduped); stopped
  // the stopped workspaces, the state bar's number: each leads its group with a Resume or Start row,
  // its asks under it, since nothing of it moves until its agent runs. ctx: {sessions, inbox, now}.
  function rows(asks, items, ctx) {
    const c = ctx || {}, now = c.now || Date.now();
    const byPath = new Map(list(items).filter(Boolean).map(it => [it.path, it]));
    const open = dedupe(asks, items);
    const groups = new Map();
    // within a workspace: its Resume or Start row first, then its asks in the one order (steputil.askOrder)
    const within = (x, y) => ((y.kind === 'stopped') - (x.kind === 'stopped')) || ST.askOrder(x.ask, y.ask);
    const order = (x, y) => (x.tier - y.tier) || ((y.holds > 0) - (x.holds > 0)) || (!ms(x.since) - !ms(y.since)) || (ms(x.since) - ms(y.since)) || str(x.id).localeCompare(str(y.id));
    for (const a of open) {
      const item = (a.workspace && byPath.get(a.workspace)) || null, session = sessionOf(a, c.sessions);
      const pips = askPips(a, item, c.inbox), name = nameOf(a, item, session);
      const { asks: asked, ...said } = sentenceOf(a, { session, pips, name });
      // a turn that ended asking nothing on work that can merge reads as the merge (steputil.askSpot)
      const merges = asked === false && ST.askSpot(a, item) === 'prs';
      if (merges) said.text = MERGE_TURN;
      const row = { id: str(a.id), ask: a, kind: 'ask', quiet: asked === false, verb: merges ? 'Merge' : asked === false ? 'Reply' : verbOf(a, item, session), tier: tierOf(a), holds: +a.holdsOthers || 0, since: str(a.since), name, path: item ? item.path : '',
        ...said, tip: destOf(a, item, name), pips, wait: waitBar(a.since, now) };
      const id = item ? item.path : 'loose:' + a.id;
      // a group outside the fleet (no workspace, a review space, a project) is You, as the bar counts it
      if (!groups.has(id)) groups.set(id, { id, path: item ? item.path : '', name, state: item && inFleet(item) ? stateOf(item, now) : 'you', rows: [] });
      groups.get(id).rows.push(row);
    }
    // A stopped agent's Resume leads its group, its asks under it. The group's state is the one
    // bucketing's (steputil.bucketOf), so the bar, the badge and the row cannot disagree.
    const halted = list(items).filter(it => inFleet(it) && stateOf({ ...it, asks: [] }) === 'stopped');
    for (const it of halted) {
      const g = groups.get(it.path) || { id: it.path, path: it.path, name: str(it.key) || str(it.name), state: 'stopped', rows: [] };
      g.rows.push(stoppedRow(it, now));
      groups.set(it.path, g);
    }
    const stopped = halted.filter(it => stateOf(it) === 'stopped');
    const out = [...groups.values()].map(g => {
      g.rows.sort(within);
      const top = g.rows[0];
      return { ...g, tier: top.tier, holds: top.holds || 0, since: top.since, more: g.rows.length - 1 };
    }).sort(order);
    return { groups: out, asks: open.length, stopped: stopped.length };
  }

  // flat are the rows as the keyboard walks them: each group's top row, the rest of an opened group
  // under it. opened: the ids of the groups whose "+N more" is open.
  function flat(groups, opened) {
    const on = opened instanceof Set ? opened : new Set(list(opened));
    return list(groups).flatMap(g => (on.has(g.id) ? g.rows : g.rows.slice(0, 1)).map((row, i) => ({ row, group: g, sub: i > 0 })));
  }

  // ---------------------------------------------------------------- the fleet: stage lanes

  // nowLine is what a workspace does right now, one sentence from its step: the stage and what its
  // working session is on, who it waits on, that it can be cleaned up, or how long it has been quiet.
  function nowLine(item, now = Date.now(), { stage: withStage = true } = {}) {
    const it = item || {}, step = obj(it.step), state = stateOf(it, now);
    const stage = list(it.stage && it.stage.steps).find(s => s.cur);
    const when = ms(it.since) ? PU.when(ms(it.since), now) : '', quiet = ms(it.since) ? PU.took(now - ms(it.since)) : '';
    if (state === 'stopped') return [withStage ? stoppedWords(it).text : stoppedWords({ ...it, stage: null }).text, when && when !== 'now' ? when : ''].filter(Boolean).join(' · ');
    if (state === 'you') return `${plural(Math.max(1, list(it.asks).filter(isOpen).length), 'ask')} for you`;
    if (state === 'agent') {
      const row = list(it.sess && it.sess.rows).find(r => r && r.state === 'work');
      const what = row && /\(([^)]+)\)/.exec(str(row.tip));
      const age = row && /^\d+\s?[smhd]$/.test(str(row.age)) ? `${str(row.age).replace(/\s/, '')} ago` : str(row && row.age);
      return [`Agent working${stage && withStage ? ' at ' + stage.label : ''}`, what ? what[1] : '', age].filter(Boolean).join(' · ');
    }
    if (state === 'others') return str(step.next) || (it.waitingOn ? `Waiting on ${it.waitingOn}` : 'Blocked on others');
    if (state === 'done') return (it.kind === 'review' || str(it.card && it.card.lane) === 'approved' ? 'Approved' : 'Merged') + ': clean it up when you like';
    // which of the two, in steputil's words (restOf): "Parked" or "Quiet · 9d"; a hidden or done one that rests in this bucket reads as it did
    if (state === 'parked') return (ST.restOf(it, now) || { text: 'Parked' }).text;
    return str(step.next) || (quiet ? `Idle for ${quiet}` : 'Idle');
  }

  // lanes are the fleet's six stage columns (Research to Ship), each workspace a chip in the stage it
  // stands at: {lanes: [{id, label, chips: [{path, name, title, lane, state, tone, working, asks,
  // line}]}], total, parked, done, max}. Review spaces have no build stage and stay out (inFleet);
  // parked ones come only with {parked: true}; merged ones are listed once, under the merge ladder
  // (done counts them). A chip's colour says who acts (its state); working says its agent runs.
  const LANES = [['research', 'Research'], ['plan', 'Plan'], ['implement', 'Implement'], ['qa', 'QA'], ['review', 'Review'], ['ship', 'Ship']];
  const STATE_RANK = Object.fromEntries(STATES.map((s, i) => [s, i]));
  function lanes(items, { now = Date.now(), parked = false } = {}) {
    const fleet = list(items).filter(inFleet);
    const all = fleet.map(it => {
      const state = stateOf(it, now), cur = str(it.stage && it.stage.cur);
      return { path: str(it.path), name: str(it.key) || str(it.name), title: str(it.title), lane: LANES.some(([id]) => id === cur) ? cur : 'research', state, tone: STATE_TONE[state], item: it,
        working: !!it.agentWorking || state === 'agent', asks: list(it.asks).filter(isOpen).length, line: nowLine(it, now), brief: nowLine(it, now, { stage: false }) };
    });
    const live = all.filter(c => c.state !== 'done');
    const chips = live.filter(c => parked || c.state !== 'parked');
    const out = LANES.map(([id, label]) => ({ id, label, chips: chips.filter(c => c.lane === id).sort((a, b) => STATE_RANK[a.state] - STATE_RANK[b.state] || a.name.localeCompare(b.name, undefined, { numeric: true })) }));
    const left = live.filter(c => !chips.includes(c)), rest = restCounts(left.map(c => c.item), now);
    for (const c of all) delete c.item;
    return { lanes: out, total: chips.length, parked: left.length, rest, done: all.length - live.length, max: Math.max(0, ...out.map(l => l.chips.length)) };
  }

  // ---------------------------------------------------------------- the merge ladder

  // ladder puts your open PRs on rungs by their distance to merge: Ready, 1 step, 2+ steps, With
  // reviewers and Drafts (a draft is yours to mark ready, whatever its checks say) ({rungs: [{id, label, prs: [pip + {rung, steps, path}]}], open}). steps is
  // todayutil.prSteps (the rung and the steps of one inbox row); pathOf gives the workspace of a
  // ticket key ('' for none).
  const RUNGS = [['ready', 'Ready'], ['one', '1 step'], ['more', '2+ steps'], ['reviewers', 'With reviewers'], ['draft', 'Drafts']];
  const STEP_WORDS = { ci: 'fix CI', rebase: 'rebase', reply: 'answer the comments', approval: 'get an approval' };
  function ladder(inbox, { steps, pathOf = () => '' } = {}) {
    const mine = list(obj(inbox).mine).filter(r => r && r.url && str(r.state || 'OPEN').toUpperCase() === 'OPEN');
    const prs = mine.map(r => {
      const s = typeof steps === 'function' ? obj(steps(r)) : { rung: 'reviewers', steps: [] };
      const rung = s.rung === 0 ? 'ready' : s.rung === 1 ? 'one' : typeof s.rung === 'number' ? 'more' : 'reviewers';
      const pip = pipOf(null, r), draft = pip.review === 'draft';
      const todo = [...(draft ? ['mark it ready for review'] : []), ...list(s.steps).map(x => STEP_WORDS[x] || str(x))];
      return { ...pip, rung: draft ? 'draft' : rung, steps: todo, path: str(pathOf(pip.key)), tip: `${pip.tip}${todo.length ? `. To merge: ${todo.join(', ')}` : ''}` };
    }).sort((a, b) => a.ref.localeCompare(b.ref, undefined, { numeric: true }));
    return { rungs: RUNGS.map(([id, label]) => ({ id, label, prs: prs.filter(p => p.rung === id) })), open: prs.length };
  }

  // ---------------------------------------------------------------- throughput

  // trend is shipped per day over the last days of the history (GET /api/today/history), oldest
  // first, today's point last: {points: [{day, n}], total, max}; null when nothing shipped in it, so
  // the chart shows only with data.
  function trend(history, days = 14) {
    const h = obj(history), end = str(h.day);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(end)) return null;
    const by = new Map(list(h.days).filter(d => d && d.day).map(d => [d.day, +d.shipped || 0]));
    const points = [];
    for (let k = days - 1; k >= 0; k--) {
      const d = new Date(Date.parse(end + 'T12:00:00Z') - k * DAY).toISOString().slice(0, 10);
      points.push({ day: d, n: by.get(d) || 0 });
    }
    const total = points.reduce((n, p) => n + p.n, 0);
    return total ? { points, total, max: Math.max(...points.map(p => p.n)), active: points.filter(p => p.n > 0).length } : null;
  }
  // SPARSE_DAYS: a trend with fewer days that shipped anything is drawn short, as dots on a line.
  const SPARSE_DAYS = 5;

  // nextRows is what the reader shows under a short open row: the other rows of its workspace
  // ({own: true}), else the rows that follow it in the list; at most max.
  function nextRows(groups, rowId, max = 2) {
    const gs = list(groups), at = gs.findIndex(g => list(g.rows).some(r => r.id === rowId));
    if (at < 0) return { own: false, name: '', rows: [] };
    const g = gs[at], own = g.rows.filter(r => r.id !== rowId);
    if (own.length) return { own: true, name: g.name, rows: own.slice(0, max) };
    return { own: false, name: '', rows: gs.slice(at + 1).map(x => x.rows[0]).filter(Boolean).slice(0, max) };
  }

  // morph makes a's children b's children (b an element or a fragment) and a's attributes b's, keeping
  // each child of a that one of b's shares a key with: its data-key, -path, -url, -rung, -lane, -for,
  // -obs, -count or -id, else its tag and first class, matched in order. A node kept keeps its focus,
  // its value, its transitions and its place for CB.motion.list; a ghost (.mo-ghost) is left to end.
  const MORPH_KEYS = ['key', 'path', 'url', 'rung', 'lane', 'for', 'obs', 'count', 'id'];
  const isGhost = n => n.nodeType === 1 && n.classList.contains('mo-ghost');
  function morphKey(n) {
    if (n.nodeType !== 1) return '#' + n.nodeType;
    const k = MORPH_KEYS.find(x => n.dataset && n.dataset[x]);
    return k ? k + ':' + n.dataset[k] : n.nodeName + '.' + (n.classList[0] || '');
  }
  function morph(a, b) {
    if (b.nodeType === 1) {
      for (const at of [...a.attributes]) if (at.name !== 'data-mo' && !b.hasAttribute(at.name)) a.removeAttribute(at.name);
      for (const at of b.attributes) if (a.getAttribute(at.name) !== at.value) a.setAttribute(at.name, at.value);
    }
    const pool = new Map();
    for (const c of a.childNodes) if (!isGhost(c)) (pool.get(morphKey(c)) || pool.set(morphKey(c), []).get(morphKey(c))).push(c);
    const next = [...b.childNodes].map(c => {
      const o = (pool.get(morphKey(c)) || []).shift();
      if (!o) return c;
      if (o.nodeType === 1) return morph(o, c);
      if (o.nodeType === 3 || o.nodeType === 8) { if (o.data !== c.data) o.data = c.data; return o; }
      return c;
    });
    let at = a.firstChild;
    for (const n of next) { if (n === at) at = at.nextSibling; else a.insertBefore(n, at); }
    while (at) { const nx = at.nextSibling; if (!isGhost(at)) at.remove(); at = nx; }
    return a;
  }

  return {
    morph, morphKey,
    summary, outsideOf, placesOf, PLACES, restWords, STATES, STATE_WORDS, STATE_TONE, STATE_TIPS, GLYPHS, PARK_DAYS, WAIT_CAP, VERBS, ALLOW, TIERS, LANES, RUNGS, RESUME, START, VERB_ICONS, verbIcon,
    isOpen, isFailed, shownItem, stateOf, glance, counts, segments, ageWords, waitBar,
    contextOf, topicsOf, sessionOf, targetOf, canStart, startWhy, START_RUNNING, startOf, clip, stoppedVerb, firstStep, agentWords, replyTo, composerHTML,
    pipOf, prPips, askPips, prRef, verbOf, tierOf, dedupe, questionIn, sessionSentence, sentenceOf, nameOf, destOf, stoppedRow, stoppedWords, detailOf, plainText, fold, nextRows, SPARSE_DAYS, offFleet, inFleet, rows, flat,
    nowLine, lanes, ladder, trend,
  };
})();

if (typeof module !== 'undefined') module.exports = homeutil;
