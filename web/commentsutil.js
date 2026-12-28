'use strict';
// commentsutil.js: pure helpers of the Comments pane (comments.js): a review's drafts triaged into
// Needs you / Straightforward / FYI, their counts and the footer's words, the keys' order, a Slack
// copy, and the round controls' words; and the PR reviewers' threads on GitHub as rows of the pane
// beside the review's own (ghComments), in the round that sent them, with the All | Ours | GitHub
// filter (SOURCES). No DOM, so the node tests load it; the browser sees it as the
// global commentsutil.

const commentsutil = (() => {
  const R = typeof reviewutil !== 'undefined' ? reviewutil : require('./reviewutil.js').reviewutil;
  const P = typeof paneutil !== 'undefined' ? paneutil : require('./paneutil.js');
  const list = v => (Array.isArray(v) ? v : []);
  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

  const GROUPS = [
    { id: 'you', label: 'Needs you', note: 'your decisions' },
    { id: 'agent', label: 'Straightforward', note: '' },
    { id: 'fyi', label: 'FYI', note: '' },
  ];
  const TRIAGE_OF = { blocking: 'you', question: 'you', point: 'agent', nit: 'fyi' };
  const SEVERITY_MARK = { blocking: '■', point: '●', question: '?', nit: '·' };

  // A prefix of an agent's draft says its severity when the draft has none: "<bot>: Blocking",
  // "<bot> Q:", "<bot> nit:" (or plain "Q:", "nit:").
  const PREFIX_BLOCKING = /^\s*(?:(?:[\w-]+\s*)?:\s*blocking\b|blocking\s*:)/i;
  const PREFIX_QUESTION = /^\s*(?:[\w-]+\s+)?q\s*:/i;
  const PREFIX_NIT = /^\s*(?:[\w-]+\s+)?nit\s*:/i;

  const isDraft = c => !!c && c.status === 'draft' && !c.round;
  const isOutdatedDraft = c => !!c && c.status === 'outdated' && !c.round;
  const pending = c => isDraft(c) || isOutdatedDraft(c);

  function severityOf(c) {
    if (c && c.severity) return c.severity;
    const body = String((c && c.body) || '');
    if (PREFIX_BLOCKING.test(body)) return 'blocking';
    if (PREFIX_QUESTION.test(body)) return 'question';
    if (PREFIX_NIT.test(body)) return 'nit';
    return 'point';
  }

  const triageOf = c => (c && c.triage) || TRIAGE_OF[severityOf(c)];
  const included = c => !c.out;
  const editedByYou = c => !!(c && c.original);

  const base = p => String(p || '').slice(String(p || '').lastIndexOf('/') + 1);

  // placeOf is where a draft is, short: "store.go:7", "plan § Approach", "approved.png"; a GitHub
  // review or conversation comment, on no line, its PR ("api#41").
  function placeOf(c) {
    if (!c) return '';
    if (c.gh && !c.file) return c.gh.ref;
    if (c.kind === 'media') return base(c.media && c.media.name);
    if (c.kind === 'doc') {
      const d = c.doc || {}, heading = d.heading || '';
      const what = d.role === 'plan' ? 'plan' : base(d.name);
      return heading ? `${what} § ${heading}` : what;
    }
    return `${base(c.file)}:${c.start || 1}`;
  }

  // A comment's row leads with its words and carries its tag line ("Bot: Disagreement · support")
  // as a chip: paneutil.leadLine decides both, for every pane. tagOf is that tag, '' for a comment
  // without one or whose only line it is (then it is all there is to read); summaryOf its words as
  // typed; sentenceOf them as a row shows them (a capital, except a reviewer's prefix or a name from
  // the code); plainLine one line of Markdown as words.
  const tagOf = c => P.leadLine(c && c.body).tag;
  const summaryOf = c => P.leadLine(c && c.body).raw;
  const sentenceOf = P.sentence;
  const plainLine = P.plainLine;

  const byPlace = (a, b) => String(a.file || placeOf(a)).localeCompare(String(b.file || placeOf(b))) || (a.start || 0) - (b.start || 0) || String(a.id).localeCompare(String(b.id));

  // groups are the drafts of a review by triage, in GROUPS' order, each sorted by place; empty
  // groups are left out. Drafts a push left without their lines (FX02) come first, as Outdated.
  // Once a review was published, the drafts left out of it are kept apart, last, as Not published:
  // yours to include in the next publish, never pending.
  const OUTDATED = { id: 'outdated', label: 'Outdated', note: 'pushed after you drafted' };
  const KEPT = { id: 'kept', label: 'Not published', note: 'tick one to include it next time' };
  const publishedAny = comments => list(comments).some(c => c && c.github);
  const keptOf = comments => (publishedAny(comments) ? list(comments).filter(c => pending(c) && c.out) : []);
  function groups(comments) {
    const kept = new Set(keptOf(comments).map(c => c.id));
    const drafts = list(comments).filter(c => pending(c) && !kept.has(c.id)), stale = drafts.filter(isOutdatedDraft), anchored = drafts.filter(isDraft);
    const byTriage = GROUPS.map(g => ({ ...g, items: anchored.filter(c => triageOf(c) === g.id).sort(byPlace) }));
    return [{ ...OUTDATED, items: stale.sort(byPlace) }, ...byTriage, { ...KEPT, items: keptOf(comments).sort(byPlace) }].filter(g => g.items.length);
  }

  // order is the drafts as the pane lists them, for J / K and "draft k of N".
  const order = comments => groups(comments).flatMap(g => g.items);

  function positionOf(comments, id) {
    const all = order(comments), i = all.findIndex(c => c.id === id);
    return i < 0 ? null : { k: i + 1, n: all.length };
  }

  // step is the id of the draft dir (1 next, -1 previous) from id, wrapping; the first with none.
  function step(comments, id, dir) {
    const all = order(comments);
    if (!all.length) return '';
    const i = all.findIndex(c => c.id === id);
    if (i < 0) return all[dir < 0 ? all.length - 1 : 0].id;
    return all[(i + dir + all.length) % all.length].id;
  }

  // counts are a review's drafts: all of them, those going (in), those left out, those you edited,
  // those that need you, and those a push left without their lines (outdated), which go to the agent
  // but cannot be published until moved; publishable are the ones in that can.
  function counts(comments) {
    const drafts = list(comments).filter(pending);
    const going = drafts.filter(included);
    const kept = keptOf(comments).length;
    return { total: drafts.length, kept, in: going.length, out: drafts.length - going.length, edited: drafts.filter(editedByYou).length, you: drafts.filter(c => triageOf(c) === 'you').length,
      outdated: drafts.filter(isOutdatedDraft).length, publishable: going.filter(isDraft).length };
  }

  // tickTip words a draft's tick for who reads it: a builder's draft goes with the round, a
  // reviewer's publishes.
  const tickTip = (on, { reviewer = false, kept = false } = {}) => (reviewer
    ? (on ? 'Publishes: click to leave it out' : kept ? 'Not published: click to include it in the next publish' : 'Left out: click to publish it')
    : (on ? 'In the round: click to leave it out' : 'Left out: click to put it in'));
  // TRIAGE_WORDS name a draft's group on its card; a reviewer's own drafts are not "for the agent".
  const triageWord = (c, { reviewer = false } = {}) => ({ you: 'your decision', agent: reviewer ? 'straightforward' : 'for the agent', fyi: 'FYI' }[triageOf(c)]);
  // triageChip is the chip beside a draft's severity: the agent's reason for where it put the draft,
  // unless that only repeats the severity ("question question"), then where it sits.
  const triageChip = (c, opts) => { const r = String((c && c.reason) || '').trim(); return r && r.toLowerCase() !== String(severityOf(c)).toLowerCase() ? r : triageWord(c, opts); };
  // moveTargets are the groups a draft can be moved to by hand: the other two.
  const moveTargets = c => GROUPS.filter(g => g.id !== triageOf(c)).map(g => ({ id: g.id, label: `Move to ${g.label}` }));

  const groupTitle = g => `${g.label} · ${g.items.length}${g.note ? ` (${g.note})` : ''}`;

  // footer is the pane's foot: the drafts, what goes and what is left out, where they go.
  function footer(n, { reviewer = false } = {}) {
    const stale = reviewer && n.outdated ? ` · ${n.outdated} outdated, not published until moved` : '';
    return {
      total: plural(n.total, 'draft'),
      detail: `${n.in} in · ${n.out - (n.kept || 0)} left out${n.kept ? ` · ${n.kept} not published` : ''} · ${n.edited} edited by you${stale}`,
      where: reviewer ? 'drafts stay yours' : 'goes to the agent only · nothing reaches GitHub',
    };
  }

  // badge is the strip's count: the drafts, orange (you) while one needs you.
  function badge(comments) {
    const n = counts(comments), open = n.total - n.kept, kept = new Set(keptOf(comments).map(c => c.id));
    if (!open) return null;
    const you = list(comments).filter(c => pending(c) && !kept.has(c.id) && triageOf(c) === 'you').length;
    return { n: open, you: you > 0, tip: `${plural(open, 'draft')}${you ? ` · ${you} need${you === 1 ? 's' : ''} you` : ''}${n.kept ? ` · ${n.kept} not published` : ''}` };
  }

  // sendLabel and sendConsequence word Send round: k is every comment the round carries, the drafts
  // and the open comments of earlier rounds that ride along again. One number says it everywhere (the
  // header's chip and its primary, the Changes pane's foot, Send round's button, r29): only the
  // dialog's Details split it into drafts and comments sent again. again is kept for old callers.
  const sendLabel = (round, k, again = 0) => `Send round ${round} to agent · ${Math.max(0, k)}`;
  const sendConsequence = (round, k, again = 0) => `Sends ${plural(k, 'comment')} to the agent as round ${round}; nothing reaches GitHub`;
  // startConsequence is the send's tooltip while no agent session runs (Z7-03): the one press starts it
  const startConsequence = (round, k) => `Starts the ticket's agent, resuming its conversation where it can, with ${plural(k, 'comment')} as round ${round}; nothing reaches GitHub`;
  // publishLabel names the one act on the header's chip and the Comments pane's foot alike (r20fable-7)
  const publishLabel = k => (k ? `Submit ${k} to GitHub…` : 'Submit to GitHub…');
  const publishConsequence = k => `Opens Submit ${plural(k, 'comment')} to GitHub; nothing posts until you click Submit to GitHub`;

  const queuedRounds = R.queuedRounds;

  // queuedDrafts are a queued round's new drafts, apart from the open comments it covers again.
  function queuedDrafts(r, comments) {
    const ids = new Set(list(r.comments)), mine = list(comments).filter(c => ids.has(c.id));
    const fresh = mine.filter(c => !c.round || c.round === r.n);
    return { fresh, covered: mine.length - fresh.length };
  }

  function queuedTitle(r, comments) {
    const { fresh, covered } = queuedDrafts(r, comments);
    const k = fresh.length || covered || new Set(list(r.comments)).size;
    return `Round ${r.n} · queued · ${k}${fresh.length && covered ? ` · covers ${covered} open` : ''}`;
  }

  const clock = at => {
    const d = new Date(at);
    return Number.isNaN(+d) ? '' : `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  };

  // chatText is a plain-text copy of drafts for chat: a title line, then one bullet per draft.
  function chatText(drafts, { title = '' } = {}) {
    const rows = list(drafts).map(c => `• \`${placeOf(c)}\` ${summaryOf(c)}`);
    return [title, ...rows].filter(Boolean).join('\n');
  }

  // ---- the pane as Drafts | Open | Resolved with a fold line per round in every tab (D39, D42)

  const TABS = [{ id: 'drafts', label: 'Drafts' }, { id: 'open', label: 'Open' }, { id: 'resolved', label: 'Resolved' }];

  // ANSWERED is the one word for a comment answered and left open (roundsutil.ANSWERED says it too: N-15)
  const ANSWERED = 'answered';

  // lifeOf is where a comment is in its life: the tab it shows in, its glyph (paneutil's states), the
  // word at its right and that word's tone (a round's own state shows once, on its fold line, never
  // on each row). A draft is yours until sent; sent, it is open until resolved: answered by the agent and left
  // open it says "answered" (the answer sits under it, and the next move is yours), declined it is skipped, moved off its lines it is outdated, on GitHub it waits
  // on the author.
  function lifeOf(c, { reviewer = false, queued = [], live = 0 } = {}) {
    if (c && c.gh) return ghLife(c);
    if (pending(c)) return { tab: 'drafts', st: isOutdatedDraft(c) ? 'old' : 'draft', word: isOutdatedDraft(c) ? 'outdated' : '', tone: '' };
    const r = (c && c.resolution) || {};
    if (c.status === 'resolved') return { tab: 'resolved', st: r.declined ? 'skip' : 'ok', word: r.declined ? (reviewer ? 'declined' : 'skipped') : reviewer || c.github ? 'resolved' : 'fixed', tone: '' };
    // the agent moving the line is the point of a round: while its round is live that is work, not age
    if (c.status === 'outdated') return live && c.round === live ? { tab: 'open', st: 'run', word: 'working', tone: 'run' } : { tab: 'open', st: 'old', word: 'outdated', tone: '' };
    if (r.declined) return { tab: 'open', st: 'skip', word: 'skipped', tone: '' };
    if (r.did) return { tab: 'open', st: 'you', word: ANSWERED, tone: 'you' };
    if (c.github) return { tab: 'open', st: 'wait', word: 'on GitHub', tone: '' };
    return { tab: 'open', st: 'open', word: '', tone: '' };
  }

  // whoOf is whose a comment is, for its avatar: the GitHub mark and its reviewer for a thread on
  // GitHub (paneutil.avatar's gh:), the bot for an agent's, none for yours.
  const whoOf = c => (c && c.gh ? `gh:${c.gh.author}` : c && c.author ? 'bot' : '');

  // ---- the reviewers' threads on GitHub (GET /api/prs/feedback, the PRs pane's read: CB.prFeedback)

  // SOURCES are the list's filter: All, Ours (the review's comments), GitHub (the reviewers' threads).
  const SOURCES = [{ id: 'all', label: 'All' }, { id: 'ours', label: 'Ours' }, { id: 'github', label: 'GitHub' }];
  const GH_ID = 'gh:';
  const ghIdOf = id => (String(id || '').startsWith(GH_ID) ? String(id).slice(GH_ID.length) : '');
  // ghComments are a workspace's PR feedback as rows of the pane: each thread, review summary and
  // conversation comment of someone else on its PRs (a bot's only once a round sent it), {id: "gh:"
  // and GitHub's id, gh: {id, kind, url (on GitHub), pr, ref, author, bot, replies, outdated, drafted},
  // file, start, end, body, status (open or resolved, GitHub's), round, created, updated}. round is
  // the round that sent it: a round of PR feedback names its ids (prFeedback), and Include in round
  // makes a draft of it whose words are draftBody's (then the draft's round, drafted while the draft
  // waits); 0 for none. refOf and draftBody are prsutil's.
  function ghComments(feedback, st, { refOf = u => u, draftBody = null } = {}) {
    const sentIn = new Map(), ours = list(st && st.comments);
    for (const r of list(st && st.rounds)) for (const id of list(r && r.prFeedback)) sentIn.set(String(id), r.n);
    const out = [];
    for (const pr of list(feedback && feedback.prs)) {
      const ref = refOf(pr.url);
      for (const it of list(pr && pr.items)) {
        if (!it || !it.id || it.mine) continue;
        const copy = typeof draftBody === 'function' ? ours.find(c => c && c.body === draftBody(it, ref)) : null;
        const round = sentIn.get(String(it.id)) || (copy && copy.round) || 0, drafted = !round && !!copy && pending(copy);
        if (it.bot && !round) continue;
        const replies = list(it.replies), last = replies.length ? replies[replies.length - 1].at : '';
        const end = +it.line || 0, start = +it.startLine > 0 && +it.startLine <= end ? +it.startLine : end;
        out.push({ id: GH_ID + it.id, gh: { id: String(it.id), kind: it.kind, url: String(it.url || pr.url), pr: pr.url, ref, author: String(it.author || ''), bot: !!it.bot, replies, outdated: !!it.outdated, drafted, missing: !!it.missing },
          file: String(it.rel || ''), side: it.side === 'old' ? 'old' : 'new', start, end, body: String(it.body || ''), status: it.resolved ? 'resolved' : 'open', round,
          created: String(it.at || ''), updated: String(last || it.at || '') });
      }
    }
    return out;
  }
  // ghLife is a GitHub thread's life in the pane: open or resolved as GitHub has it; open, it is
  // outdated where its lines changed since, and "in next round" while a draft of it waits.
  function ghLife(c) {
    if (c.status === 'resolved') return { tab: 'resolved', st: 'ok', word: 'resolved', tone: '' };
    return { tab: 'open', st: c.gh.outdated ? 'old' : 'open', word: c.gh.drafted ? 'in next round' : c.gh.outdated ? 'outdated' : '', tone: '' };
  }
  // ghFoldMeta is the words of the fold of GitHub threads no round sent.
  const ghFoldMeta = (items, tab) => (tab === 'resolved' ? `${plural(list(items).length, 'thread')} resolved on GitHub` : `${list(items).length} not sent to the agent`);

  // tabsModel is the pane's content: per tab its count and its folds, each a round line and its
  // comments. Drafts hold the round being written (and, in a review space, the drafts kept out of
  // the last publish); Open and Resolved a fold per round sent, newest first, and per review posted
  // to GitHub. The newest fold of a tab starts open, the older ones folded and dim. moved is how
  // many comments of a round are in Resolved by now: the Open tab says so under that round's fold.
  // github are the reviewers' threads (ghComments): Open and Resolved show them by the round that
  // sent them, those no round sent in an "On GitHub" fold at the top; source keeps the list to ours
  // or to GitHub's (SOURCES), sources counting each.
  function tabsModel(st, { reviewer = false, github = [], source = 'all' } = {}) {
    const all = list(st && st.comments), gh = list(github);
    const comments = source === 'github' ? [] : all, rounds = list(st && st.rounds);
    const queued = queuedRounds(st).map(r => r.n);
    const newest = rounds[rounds.length - 1], live = newest && newest.delivered && !newest.outcome ? newest.n : 0;
    // life is worked out once per comment per model: the folds, counts and words all read it (perf #7)
    const lives = new Map(), life = c => { let l = lives.get(c); if (!l) { l = lifeOf(c, { reviewer, queued, live }); lives.set(c, l); } return l; };
    const kept = keptOf(comments), keptIds = new Set(kept.map(c => c.id)), drafting = order(comments).filter(c => !keptIds.has(c.id));
    const next = Math.max(1, (st && st.round) || 1), bots = drafting.filter(c => c.author).length;
    const drafts = [];
    if (drafting.length) drafts.push({ id: 'd', kind: 'drafting', st: 'draft', label: reviewer ? 'Your review' : `Round ${next}`,
      meta: draftingMeta(drafting, { reviewer, bots, again: reviewer ? 0 : going(comments, st).again }), hint: reviewer ? 'to GitHub' : 'to the agent', items: drafting });
    if (kept.length) drafts.push({ id: 'kept', kind: 'kept', st: 'none', label: KEPT.label, meta: KEPT.note, items: kept.slice().sort(byPlace), dim: true });
    const sent = [...comments.filter(c => !pending(c)), ...(source === 'ours' ? [] : gh)];
    const reviews = [...new Set(sent.filter(c => c.github && !c.round).sort((a, b) => String(a.created || '').localeCompare(String(b.created || ''))).map(c => c.github))];
    // each sent comment's fold is worked out once, and each fold's comments kept by it (perf #7: a
    // filter of every comment per fold was quadratic, 42k calls a draw at 500 comments)
    const reviewAt = new Map(reviews.map((g, i) => [g, i + 1])), byGroup = new Map();
    const groupOf = c => (c.round ? `r${c.round}` : c.gh ? 'gh' : c.github ? `g${reviewAt.get(c.github)}` : 'r0');
    for (const c of sent) { const g = groupOf(c); if (!byGroup.has(g)) byGroup.set(g, []); byGroup.get(g).push(c); }
    const groups = [...new Set([...rounds.map(r => `r${r.n}`), ...byGroup.keys()])];
    const rank = id => (id === 'gh' ? 2e6 : id[0] === 'g' ? 1e6 : 0) + (+id.slice(1) || 0);
    const foldsOf = tab => groups.sort((a, b) => rank(b) - rank(a)).map(id => {
      const mine = byGroup.get(id) || [], items = mine.filter(c => life(c).tab === tab).sort(byPlace), n = +id.slice(1) || 0;
      if (id === 'gh') return { id, kind: 'github', n: 0, label: 'On GitHub', meta: ghFoldMeta(items, tab), items, total: mine.length, queued: false, moved: 0 };
      return { id, kind: id[0] === 'g' ? 'review' : 'round', n, label: id[0] === 'g' ? `Review ${n}` : n ? `Round ${n}` : 'Outside a round', items, total: mine.length,
        queued: id[0] === 'r' && queued.includes(n), moved: tab === 'open' ? mine.filter(c => life(c).tab === 'resolved').length : 0 };
    }).filter(f => f.items.length || (tab === 'open' && f.queued)).map((f, i) => ({ ...f, dim: i > 0 }));
    const open = foldsOf('open'), resolved = foldsOf('resolved'), count = folds => folds.reduce((n, f) => n + f.items.length, 0);
    // Open holds two sets the Board's card counts apart (board.ReviewSummary): the comments on the
    // code as it is, and the outdated ones, whose lines changed since
    const outdated = open.reduce((n, f) => n + f.items.filter(c => c.status === 'outdated').length, 0), parts = { current: count(open) - outdated, outdated };
    return { reviewer, tabs: TABS.map(t => ({ ...t, count: count({ drafts, open, resolved }[t.id]), ...(t.id === 'open' && outdated ? { tip: openLine(parts) } : {}) })), folds: { drafts, open, resolved }, life, empty: !all.length && !gh.length, open: parts,
      source, sources: gh.length ? SOURCES.map(x => ({ ...x, count: x.id === 'all' ? all.length + gh.length : x.id === 'ours' ? all.length : gh.length, on: x.id === source })) : [] };
  }

  // openLine says what Open counts when some of it is outdated: "7 on current lines · 18 outdated".
  // The Board's card says the first with the drafts as its "open", and the outdated in its tooltip.
  const openLine = p => (p && p.outdated ? `${p.current} on current lines · ${p.outdated} outdated` : '');

  // draftingMeta is the drafting fold's words: how many go and how many are left out, the same pair
  // the header's Send button counts ("20 going · 1 left out"); all going, only the count. Where the
  // open comments of earlier rounds go again (again), it splits the round's one number once, as Send
  // round's Details do, so the Drafts tab's count beside the header's never reads as a contradiction:
  // "21 drafts + 123 open from earlier rounds".
  function draftingMeta(drafting, { reviewer = false, bots = 0, again = 0 } = {}) {
    const going = drafting.filter(included).length, out = drafting.length - going;
    const what = again > 0 && !reviewer ? `${plural(going, 'draft')} + ${again} open from earlier rounds${out ? ` · ${out} left out` : ''}`
      : out ? `${going} going · ${out} left out` : `drafting · ${plural(drafting.length, 'comment')}`;
    return `${what}${reviewer && bots ? ` · ${bots} by the reviewer` : ''}`;
  }

  // outsideMeta is the words of the fold of comments sent outside a round: Resolved, how many and when
  // the newest was ("3 resolved · last Dec 16", when the moment's words: paneutil.when); Open, how
  // many were not sent in a round.
  function outsideMeta(items, tab, when) {
    const n = list(items).length;
    if (tab !== 'resolved') return `${n} not sent in a round`;
    const last = list(items).map(c => Date.parse((c && c.updated) || '') || 0).reduce((a, b) => Math.max(a, b), 0), at = last ? when(new Date(last).toISOString()) : '';
    return `${n} resolved${at ? ` · last ${at}` : ''}`;
  }

  // going is what Send round carries, the one count of it (the Send button, the header's drafts chip,
  // Rounds' drafting line): all, the ticked drafts and the open comments of earlier rounds the server
  // sends again (again; reviewutil.submitPlan's open, with state); out, the drafts left out.
  // Its second argument is the review's state, or a plan Send round already worked out ({open, drafts}).
  function going(comments, from = null) {
    const n = counts(comments), p = !from ? null : ('open' in from && 'drafts' in from) ? from : R.submitPlan(from);
    const again = p ? Math.max(0, (+p.open || 0) - (+p.drafts || 0)) : 0;
    return { all: n.in + again, again, out: n.out - (n.kept || 0) };
  }

  // sendOf is what Send round of a workspace carries, {n: the round, all, again, out (as going), in:
  // the drafts that go}: from its review's state (state, its comments) once read, else from the
  // summary the server sends with its ticket (ticket.review: round, going, in, out), so a workspace
  // not opened yet offers the Send round it will once opened (Z4-22); null with neither.
  function sendOf(state, summary) {
    if (state) { const g = going(state.comments, state); return { n: R.nextRound(state).n, ...g, in: counts(state.comments).in }; }
    if (!summary) return null;
    const all = Math.max(0, +summary.going || 0), inN = Math.max(0, +summary.in || 0);
    return { n: Math.max(1, +summary.round || 1), all, again: Math.max(0, all - inN), out: Math.max(0, +summary.out || 0), in: inN };
  }

  // foldGlyph is a round line's glyph in a tab: the tab's meaning, not the round's state. Resolved
  // is done (ok); Open asks you only where one of its rows does, runs while the agent works on it.
  function foldGlyph(tab, items, life, { live = false, queued = false } = {}) {
    if (tab === 'resolved') return 'ok';
    if (list(items).some(c => life(c).st === 'you')) return 'you';
    return live ? 'run' : queued ? 'wait' : 'open';
  }

  // commonWord is the state word most of a fold's rows share when more than one row has it: those
  // rows leave it out (their glyph says it, and the fold's bar counts it), so a word at a row's right
  // is the exception worth reading: skipped, answered, outdated.
  function commonWord(items, life) {
    const n = new Map();
    for (const c of list(items)) { const w = life(c).word; if (w) n.set(w, (n.get(w) || 0) + 1); }
    const top = [...n.entries()].sort((a, b) => b[1] - a[1])[0];
    return top && top[1] > 1 && !['answered', 'outdated', 'queued'].includes(top[0]) ? top[0] : '';
  }

  // bandOf is the pane's visual where it is wide: Drafts | Open | Resolved as the parts of one bar,
  // each its tab (a click picks it), so the counts show once: [{id, label, count, kind, on}]. A part
  // of none is its empty track, never a full bar in its colour (Z6-09).
  const BAND_KIND = { drafts: 'open', open: 'rp', resolved: 'ok' };
  const bandOf = (m, tab) => m.tabs.map(t => ({ id: t.id, label: t.label, count: t.count, kind: +t.count > 0 ? BAND_KIND[t.id] : '', on: t.id === tab }));

  // firstTab is the tab the pane opens on: Drafts while any, else Open while any, else Resolved
  // while any, else Drafts (the empty state teaches there).
  function firstTab(m) {
    const n = Object.fromEntries(m.tabs.map(t => [t.id, t.count]));
    return n.drafts ? 'drafts' : n.open ? 'open' : n.resolved ? 'resolved' : 'drafts';
  }

  // roundSaid is how far a round is, in words beside its title: "5 working" while the agent is on it,
  // "queued" while it waits to go (it has no outcome yet, so no fixed count), "1 of 5 fixed" after.
  const roundSaid = s => (s.live ? `${s.total} working` : s.queued ? 'queued' : s.total ? `${s.counts.ok || 0} of ${s.total} fixed` : String(s.label || '').toLowerCase());

  // collapsedLine is the Comments pane as one line, for its strip tooltip and collapsed head
  // (pa-scale): the drafts waiting, else what asks you, else how far the newest round is; stat is
  // that round as Rounds counts it (roundsutil.roundStats' first), '' with no comment.
  function collapsedLine(m, stat) {
    if (!m || m.empty) return '';
    const n = id => (m.tabs.find(t => t.id === id) || {}).count || 0, clip = t => (t.length > 24 ? t.slice(0, 23).trimEnd() + '…' : t);
    if (n('drafts')) return plural(n('drafts'), 'draft');
    const asks = m.folds.open.flatMap(f => f.items.map(c => [f, c])).filter(([, c]) => m.life(c).st === 'you');
    if (asks.length) return clip(`${asks[0][0].label} · ${asks.length} ask${asks.length === 1 ? 's' : ''} you`);
    if (n('open')) return clip(stat && stat.total ? `${stat.title} · ${roundSaid(stat)}` : `${n('open')} open${m.open && m.open.outdated ? ` · ${m.open.outdated} outdated` : ''}`);
    return n('resolved') ? 'All resolved' : '';
  }

  // foldOpen says whether a fold shows its rows: as it was left (seen: id → bool), else open unless
  // it is an older round's.
  const foldOpen = (f, seen = {}) => (f.id in seen ? !!seen[f.id] : !f.dim);

  // LABELS is the one name of each action, on a row's buttons and in its menu alike (Rule 0.7).
  // labelOf picks the word for a row: a skipped comment is accepted or asked again, a draft left out
  // is put back in.
  const LABELS = { show: 'Show in editor', edit: 'Edit', reply: 'Reply', resolve: 'Resolve', reopen: 'Reopen', out: 'Leave out', discard: 'Discard', move: 'Move to new line', copy: 'Copy link', github: 'Open on GitHub' };
  const KEYS = { show: 'O', edit: 'E', reply: 'R', resolve: 'X', out: 'Space', discard: '⌫', move: 'M' };
  function labelOf(id, c, life) {
    if (c && c.gh && id === 'reopen') return 'Unresolve';
    if (c && c.gh && id === 'reply') return 'Reply on GitHub';
    if (id === 'out' && !included(c)) return 'Put back in';
    if (life && life.st === 'skip' && life.tab === 'open') return { resolve: 'Accept', reply: 'Ask again' }[id] || LABELS[id];
    return LABELS[id] || id;
  }
  const actOf = (id, c, life, quiet = false) => ({ id, label: labelOf(id, c, life), key: KEYS[id] || '', ...(quiet ? { quiet } : {}) });

  // offOf are the actions a comment's state rules out that keep their place, off, why their tooltip
  // (w127e, never hidden by state): an outdated draft is held back until moved, a comment sent is
  // neither left out nor discarded, and one posted to GitHub reopens there. Their keys do nothing.
  const sentWhy = c => (c.round ? `Sent with round ${c.round}` : c.github ? 'Posted to GitHub' : 'Not a draft');
  function offOf(id, c, life) {
    const why = id === 'out' && life.tab === 'drafts' ? 'Outdated: held back until moved'
      : id === 'out' ? `${sentWhy(c)}: only a draft is left out` : id === 'discard' ? `${sentWhy(c)}: Resolve it instead` : id === 'reopen' ? 'Posted to GitHub: reopen its thread there' : '';
    return { ...actOf(id, c, life, true), why };
  }

  // rowActs are an open row's buttons, by where the comment is in its life (the keys are the pane's).
  // None shows it in the editor: the click that opened the row went there (Rule 0.6).
  function rowActs(c, life) {
    const a = (id, quiet) => actOf(id, c, life, quiet), off = id => offOf(id, c, life);
    const sent = [off('out'), off('discard')];
    // a GitHub thread: Reply and Resolve or Unresolve, the Feedback tab's own; a review summary or a
    // conversation comment has no thread to resolve
    if (c && c.gh) return [a('reply'), ...(c.gh.kind !== 'thread' ? [] : [a(life.tab === 'resolved' ? 'reopen' : 'resolve', true)]), a('github', true)];
    if (life.tab === 'drafts') return life.st === 'old' ? [a('move'), a('edit', true), off('out'), a('discard', true)] : [a('edit'), a('out'), a('discard', true)];
    if (life.tab === 'resolved') return c.github ? [off('reopen'), a('reply', true), ...sent] : [a('reopen'), a('reply', true), ...sent];
    if (life.st === 'you') return [a('resolve'), ...sent];
    if (life.st === 'old') return [a('resolve'), a('reply', true), ...sent];
    if (life.st === 'skip') return [a('resolve'), a('reply', true), ...sent];
    return [a('reply'), a('resolve', true), ...sent];
  }

  // rowMenu is a row's ⋯, and its right click (D-panesA-14): Show in editor, then exactly the row's
  // buttons, then Copy link (Discard last for a draft); '-' parts them. An answer that asks you has
  // its reply box open, so its menu lists Reply too.
  function rowMenu(c, life) {
    const draft = life.tab === 'drafts', a = id => actOf(id, c, life), off = id => ({ ...offOf(id, c, life), quiet: undefined });
    if (c && c.gh) return [...(c.file && !c.gh.missing ? [a('show')] : []), ...rowActs(c, life).map(x => ({ ...x, quiet: undefined })), '-', a('copy')];
    const items = [a('show')];
    if (draft) items.push(...(life.st === 'old' ? [a('move'), a('edit'), off('out')] : [a('edit'), a('out')]));
    else {
      items.push(a('reply'));
      if (life.tab === 'open') items.push(a('resolve'));
      if (life.tab === 'resolved') items.push(c.github ? off('reopen') : a('reopen'));
      items.push(off('out'));
    }
    items.push('-', a('copy'));
    items.push(draft ? a('discard') : off('discard'));
    return items;
  }

  // keyAct is the action a key means on the row picked: E edit, R reply, X resolve, Space leave out
  // or put back, O show in editor, M move an outdated draft, ⌫ discard a draft; '' when the row has
  // no such action. R is Reply: no pane refreshes on a key.
  function keyAct(key, c, life, opts) {
    const want = { e: 'edit', r: 'reply', x: 'resolve', ' ': 'out', o: 'show', m: 'move', backspace: 'discard', delete: 'discard' }[String(key || '').toLowerCase()] || '';
    if (!want || !c) return '';
    const has = [...rowMenu(c, life, opts), ...rowActs(c, life, opts)].some(x => x && x.id === want && !x.why);
    return has ? want : '';
  }

  // linkOf is what Copy link copies: where the comment is, from the workspace.
  const linkOf = c => (c.gh ? c.gh.url : c.kind === 'media' ? String((c.media && c.media.name) || '') : c.kind === 'doc' ? `${(c.doc && c.doc.name) || ''}${c.start ? ':' + c.start : ''}` : `${c.file}:${c.start || 1}`);

  // draftFields are what a discarded draft is written again from (Undo), and what a reply starts as:
  // the same place, new words.
  // draftMeta is a draft's meta, as its card in the diff reads it (review.js draftRow): in or left out
  // and that state's word, its severity and triage chips, and "draft k of N" of the pane's order.
  function draftMeta(c, comments, { reviewer = false } = {}) {
    const on = included(c), kept = !on && keptOf(comments).some(x => x.id === c.id);
    return { on, kept, state: on ? (reviewer ? 'Publishes' : 'In the round') : kept ? 'Not published' : 'Left out', tip: tickTip(on, { reviewer, kept }),
      sev: severityOf(c), triage: triageOf(c), chip: triageChip(c, { reviewer }), at: positionOf(comments, c.id) };
  }
  // openShape is how an open row shows its comment: compact (the lead line, the meta and the actions)
  // while the editor beside it draws the comment inline, so the words are not said twice; full (the
  // line and the words too) where it cannot: the pane maximized, a comment on a capture or a document,
  // a file the diff does not show or an editor with no room.
  const openShape = (c, { maxed = false, inline = false } = {}) => (c && !c.kind && !maxed && inline ? 'compact' : 'full');

  // ---- sections (r21 A2): a list's rows under heads by what they are on, in this order: Code (by
  // repo where the space has more than one), the Plan, each QA report, each other document by its
  // name, then Media. sectionOf names a comment's section {id, kind, name, order}; the name is the
  // one the thread column's "On <doc>" uses too. sectionsOf groups items, keeping their order inside a
  // section: [{id, kind, name, items, repos}] (repos [{repo, items}] for Code in more than one repo,
  // else null). heads says the list shows heads at all: more than one section.
  const SECTION_RANK = { code: 0, plan: 1, qa: 2, doc: 3, media: 4 };
  const docTitle = (name, key) => {
    const b = base(name).replace(/\.md$/i, ''), pre = String(key || '').toLowerCase() + '-', k = key && b.toLowerCase().startsWith(pre) ? b.slice(pre.length) : b;
    const w = k.replace(/[-_]+/g, ' ').trim() || b;
    return w ? w[0].toUpperCase() + w.slice(1) : 'Document';
  };
  function sectionOf(c) {
    if (!c || !c.kind) return { id: 'code', kind: 'code', name: 'Code', order: [SECTION_RANK.code, 0, ''] };
    if (c.kind === 'media') return { id: 'media', kind: 'media', name: 'Media', order: [SECTION_RANK.media, 0, ''] };
    const d = c.doc || {}, name = d.name || '';
    if (d.role === 'plan') return { id: 'plan', kind: 'plan', name: 'Plan', order: [SECTION_RANK.plan, 0, ''] };
    const qa = /(?:^|[-_])qa[-_](\d+)\.md$/i.exec(base(name));
    if (qa || d.role === 'qa') return { id: 'doc:' + name, kind: 'qa', name: qa ? `QA ${+qa[1]} report` : docTitle(name, d.key), order: [SECTION_RANK.qa, qa ? +qa[1] : 0, name] };
    if (d.role === 'handoff') return { id: 'doc:' + name, kind: 'doc', name: 'Hand-off', order: [SECTION_RANK.doc, 0, 'hand-off'] };
    return { id: 'doc:' + name, kind: 'doc', name: docTitle(name, d.key), order: [SECTION_RANK.doc, 0, docTitle(name, d.key).toLowerCase()] };
  }
  const byOrder = (a, b) => a.order[0] - b.order[0] || a.order[1] - b.order[1] || String(a.order[2]).localeCompare(String(b.order[2]));
  function sectionsOf(items, { repoOf = null } = {}) {
    const by = new Map();
    for (const c of list(items)) {
      const s = sectionOf(c);
      if (!by.has(s.id)) by.set(s.id, { ...s, items: [] });
      by.get(s.id).items.push(c);
    }
    const out = [...by.values()].sort(byOrder).map(({ order, ...s }) => ({ ...s, repos: null }));
    const code = out.find(s => s.kind === 'code');
    if (code && typeof repoOf === 'function') {
      const repos = new Map();
      for (const c of code.items) { const r = repoOf(c.file || '') || ''; if (!repos.has(r)) repos.set(r, []); repos.get(r).push(c); }
      if (repos.size > 1) code.repos = [...repos.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([repo, rs]) => ({ repo, items: rs }));
    }
    return out;
  }
  const heads = sections => list(sections).length > 1;
  // shortPlace is a row's place under its section's head: the head names the document, so a row of a
  // document says the passage only ("Criteria › R-05", else its lines "L12–13"), and neither it nor a
  // capture's name repeats the ticket's key ("PROJ-12 QA 1" → "QA 1", "proj-12_after.png" →
  // "after.png"); a code row keeps file:line.
  const unkeyed = (s, key) => { const k = String(key || ''), t = String(s || ''); return k && t.toLowerCase().startsWith(k.toLowerCase()) ? t.slice(k.length).replace(/^[\s\-_—–›:·]+/, '') : t; };
  function shortPlace(c, { key = '' } = {}) {
    if (!c || !c.kind) return placeOf(c);
    const k = key || (c.doc && c.doc.key) || '';
    if (c.kind === 'media') return unkeyed(placeOf(c), k) || placeOf(c);
    return unkeyed((c.doc || {}).heading, k) || R.lineLabel(c.start || 1, c.end || c.start || 1);
  }

  const draftFields = (c, body = c.body) => {
    const f = { file: c.file || '', side: c.side || '', start: c.start || 0, end: c.end || 0, anchor: c.anchor || '', body };
    for (const k of ['kind', 'media', 'doc', 'hunk', 'severity', 'triage', 'replyTo']) if (c[k]) f[k] = c[k];
    return f;
  };
  // replyFields are a reply to c, a comment sent: a draft at its place that names it (replyTo), so it
  // shows under c's thread and says in Drafts what it answers (Z6-06)
  const replyFields = (c, body) => ({ ...draftFields(c, body), ...(c.round > 0 ? { replyTo: c.id } : {}) });
  // replyOf is the comment a reply answers, of the comments listed; null for any other comment.
  // repliesOf are the drafts that answer c.
  const replyOf = (c, comments) => (c && c.replyTo ? list(comments).find(x => x.id === c.replyTo) || null : null);
  const repliesOf = (c, comments) => (c ? list(comments).filter(x => x.replyTo === c.id && x.status === 'draft') : []);

  return { sendOf, ANSWERED,
    roundSaid,
    TABS, SOURCES, ghComments, ghIdOf, ghLife, ghFoldMeta, openLine, lifeOf, whoOf, tabsModel, firstTab, collapsedLine, foldOpen, foldGlyph, commonWord, bandOf, draftingMeta, outsideMeta, going, LABELS, labelOf, rowActs, rowMenu, keyAct, linkOf, draftFields, replyFields, replyOf, repliesOf, draftMeta, openShape,
    GROUPS, OUTDATED, KEPT, keptOf, tickTip, triageWord, triageChip, moveTargets, TRIAGE_OF, SEVERITY_MARK, isDraft, pending, severityOf, triageOf, included, editedByYou, placeOf, tagOf, plainLine, sentenceOf, summaryOf, groups, order, positionOf, step,
    sectionOf, sectionsOf, heads, shortPlace,
    counts, going, groupTitle, footer, badge, sendLabel, sendConsequence, startConsequence, publishLabel, publishConsequence, queuedRounds, queuedDrafts, queuedTitle, clock, chatText,
  };
})();

if (typeof module !== 'undefined') module.exports = commentsutil;
