'use strict';
// prsutil.js: pure helpers of the PRs tool (prs.js), a workspace's pull requests in the right panel:
// whether it shows and its button's title (toolOf), a PR's details in words (prFacts), the feedback
// its reviewers left on GitHub (GET /api/prs/feedback's items) grouped by file, each with an excerpt,
// its place and chips, the line a thread shows on in an editor of its file and the text its marker
// looks for there (markersOf), the order Next and Previous walk the unresolved feedback in, a file's
// threads as their markers show (walkList, walkStep), what Send to agent sends and how it went
// (sendPlan, sendOutcome), the PR announcement the profile words (prAnnounce): its message (announceText),
// its button and its toast, which entries offer Ready for review, its confirm and how it went
// (readyOf, readyText, readyOutcome), and a review thread's Reply, Resolve and Unresolve, what they
// send and how they went (threadActs, threadBody, threadOutcome). No DOM or prs.js state, so the node
// tests load it; the browser sees it as the global prsutil.

const prsutil = (() => {
  const du = typeof dashutil !== 'undefined' ? dashutil : require('./dashutil.js');
  const R = typeof reviewutil !== 'undefined' ? reviewutil : require('./reviewutil.js').reviewutil;
  const P = typeof wbprofile !== 'undefined' ? wbprofile : require('./profile.js');

  // The kinds of a feedback item, of a workspace with pull requests and a thread's base side, as
  // prfeedback.go answers them.
  const THREAD = 'thread', REVIEW = 'review', COMMENT = 'comment';
  const WS_TICKET = 'ticket';
  const SIDE_OLD = 'old';
  const CHANGES_REQUESTED = 'CHANGES_REQUESTED';
  // LAYER is the GitHub threads' markers among the editors' comment markers (CB.decor.comments),
  // beside the review's own; MARK their kinds: a thread unresolved, outdated or resolved.
  const LAYER = 'gh';
  const MARK = { open: 'gh', outdated: 'gh-od', resolved: 'gh-done' };
  const EXCERPT_MAX = 140;  // characters of a comment its row in the list shows
  const ANCHOR_LINES = 3;   // lines of the diff a thread was left on that its marker looks for in the file
  const ANCHOR_REACH = 200; // lines around GitHub's line its marker looks for them in: the branch may have moved on since
  const MS = { minute: 60e3, hour: 3600e3, day: 86400e3, week: 7 * 86400e3 };
  const ON_GITHUB = /^https:\/\/github\.com\//i; // the pull requests Workbench writes to, as gh -R names them

  const str = v => (v == null ? '' : String(v));
  const list = v => (Array.isArray(v) ? v : []);
  const plural = (n, word) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;
  const andList = ws => (ws.length < 2 ? ws.join('') : `${ws.slice(0, -1).join(', ')} and ${ws[ws.length - 1]}`);
  const baseName = p => str(p).slice(str(p).lastIndexOf('/') + 1);
  const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  const webURL = u => (/^https?:\/\//i.test(str(u)) ? str(u) : '');

  // ---- the tool and a PR's details

  // toolOf is a workspace's PRs tool, from GET /api/prs/workspace's answer (null before it came):
  // {on, n, title, prs, ticket, key, session}: on while the workspace has pull requests, its strip
  // button titled "PRs: <n>"; ticket for a ticket's or a no-ticket item's space, whose Claude session
  // Send to agent reaches, session its name ('' while it has none: a send resumes the ticket's
  // conversation, or starts one).
  function toolOf(ws) {
    const prs = list(ws && ws.prs).filter(du.isPRURL);
    return { on: prs.length > 0, n: prs.length, title: `PRs: ${prs.length}`, prs, ticket: !!ws && ws.kind === WS_TICKET, key: str(ws && ws.key), session: str(ws && ws.session) };
  }

  // groupsOf groups a workspace's PRs (toolOf's prs, in the server's order) by head branch, as GET
  // /api/prs/workspace's heads name them: [{branch, bases, prs}], bases the branches they merge into,
  // each once; a PR of no known branch is in a group named ''.
  function groupsOf(ws, prs) {
    const heads = (ws && ws.heads) || {}, out = [];
    for (const url of prs) {
      const h = heads[url] || {}, branch = str(h.branch), base = str(h.base), last = out[out.length - 1];
      const g = last && last.branch === branch ? last : out[out.push({ branch, bases: [], prs: [] }) - 1];
      g.prs.push(url);
      if (base && !g.bases.includes(base)) g.bases.push(base);
    }
    return out;
  }

  // mergeFeedback puts GET /api/prs/feedback's answer of some PRs (a PR's own Get feedback) into the
  // feedback read before (was, null for none): those PRs' read anew, the others' kept, in the order
  // the workspace lists them (order), any it no longer lists left out; fetchedAt the earliest read.
  function mergeFeedback(was, answer, order) {
    const got = new Map(list(answer && answer.prs).map(p => [p.url, p]));
    const old = new Map(list(was && was.prs).map(p => [p.url, p]));
    const prs = list(order).map(u => got.get(u) || old.get(u)).filter(Boolean);
    const fetchedAt = prs.map(p => str(p.fetchedAt)).filter(Boolean).sort()[0] || '';
    return { ...(was || {}), ...answer, prs, fetchedAt };
  }

  // chunks cuts a list into lists of at most n, as GET /api/prs takes PRs.
  const chunks = (xs, n) => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));

  // refOf names a pull request by its address as the pane does: repo#N.
  const refOf = url => { const r = du.prRef(url); return r.number ? `${r.repo}#${r.number}` : str(url); };

  const REVIEWED = {
    APPROVED: { text: 'approved', tone: 'ok' }, CHANGES_REQUESTED: { text: 'changes requested', tone: 'bad' },
    COMMENTED: { text: 'commented', tone: '' }, DISMISSED: { text: 'dismissed', tone: '' },
  };
  const DECISION = { APPROVED: { text: 'Approved', tone: 'ok' }, CHANGES_REQUESTED: { text: 'Changes requested', tone: 'bad' }, REVIEW_REQUIRED: { text: 'Review required', tone: 'warn' } };

  // reviewOf is where a pull request's review stands: GitHub's decision, {text, tone} ('' for a repo
  // that requires no review, whose reviewers then speak for it), and its people: each reviewer's
  // latest review, asked again where a review was requested of them since, then those asked for one
  // who gave none yet, [{login, text, tone, at}].
  function reviewOf(pr) {
    const asked = list(pr.reviewRequested), people = [];
    for (const r of list(pr.reviewers)) {
      if (!r || !r.login) continue;
      const said = REVIEWED[r.state] || { text: str(r.state).toLowerCase(), tone: '' }, again = asked.includes(r.login);
      people.push({ login: r.login + (r.bot ? ' (bot)' : ''), text: said.text + (again ? ', asked again' : ''), tone: again ? 'warn' : said.tone, at: str(r.at) });
    }
    for (const who of asked) if (who && !list(pr.reviewers).some(r => r && r.login === who)) people.push({ login: who, text: 'requested', tone: 'warn', at: '' });
    return { ...(DECISION[pr.reviewDecision] || { text: '', tone: '' }), people };
  }

  // ciOf is a pull request's checks: {key (green, red, running or none), text, failing}, failing the
  // checks that failed, each {name, url}, url '' when GitHub gave no web page of its run.
  function ciOf(pr) {
    const key = ['green', 'red', 'running'].includes(pr.checks) ? pr.checks : 'none';
    const failing = list(pr.failing).filter(c => c && c.name).map(c => ({ name: str(c.name), url: webURL(c.url) }));
    return { key, text: key === 'red' && failing.length ? `${plural(failing.length, 'check')} failing` : du.checksText(key), failing };
  }

  // mergeOf says what keeps an open pull request from merging cleanly: a conflict with its base, or
  // being behind it, {text, tone}; null with nothing to say.
  function mergeOf(pr) {
    if (str(pr.state) !== 'OPEN') return null;
    if (pr.mergeable === 'CONFLICTING' || pr.mergeState === 'DIRTY') return { text: 'Conflicts with its base', tone: 'bad' };
    return pr.mergeState === 'BEHIND' ? { text: 'Behind its base', tone: 'warn' } : null;
  }

  // threadsOf counts a pull request's review threads, those unresolved of all: {text, tone}.
  function threadsOf(pr) {
    const t = pr.threads || {}, open = +t.unresolved || 0, all = +t.total || 0;
    if (!all) return { text: 'No review threads', tone: '' };
    return open ? { text: `${open.toLocaleString()} unresolved of ${plural(all, 'thread')}`, tone: 'warn' } : { text: `${plural(all, 'thread')}, all resolved`, tone: 'ok' };
  }

  // prFacts are a pull request's details as the pane lists them, from its GET /api/prs row: {state
  // (dashutil.prState's chip), ci (ciOf), review (reviewOf), merge (mergeOf), threads (threadsOf),
  // updatedAt}.
  function prFacts(pr) {
    const p = pr || {};
    return { state: du.prState(p), ci: ciOf(p), review: reviewOf(p), merge: mergeOf(p), threads: threadsOf(p), updatedAt: str(p.updatedAt) };
  }

  // ---- the feedback

  // shows reports whether the pane shows an item: unresolved, or resolved too with all.
  const shows = (it, all) => !!it && (all || !it.resolved);
  // open reports whether an item is feedback for the agent: unresolved and someone else's.
  const open = it => !!it && !it.resolved && !it.mine;

  // feedbackGroups lists a PR's feedback (GET /api/prs/feedback's PR) as the pane does: its threads
  // by file, each file where its first thread comes (the server's order: by file), its threads as
  // their markers show in workspace ws's editors (byPlace, runsOf(path) giving a file's change runs),
  // then the conversation, its review summaries and comments; the resolved ones only with all. [{key,
  // label, missing, items}], a file labelled by its path from the workspace.
  function feedbackGroups(pr, { all = false, ws = '', runsOf = () => [] } = {}) {
    const files = new Map(), talk = [];
    for (const it of list(pr && pr.items)) {
      if (!shows(it, all)) continue;
      if (it.kind !== THREAD) { talk.push(it); continue; }
      const label = str(it.rel || it.path);
      if (!files.has(label)) files.set(label, { key: 'f:' + label, label, missing: !!it.missing, items: [] });
      files.get(label).items.push(it);
    }
    const out = [...files.values()];
    for (const f of out) f.items.sort(byPlace(ws, runsOf));
    if (talk.length) out.push({ key: 'conversation', label: 'Conversation', missing: false, items: talk });
    return out;
  }

  // feedbackCount counts a PR's feedback for its head: "3 unresolved of 7", '' for none.
  function feedbackCount(pr) {
    const items = list(pr && pr.items), unresolved = items.filter(it => it && !it.resolved).length;
    return items.length ? `${unresolved.toLocaleString()} unresolved of ${items.length.toLocaleString()}` : '';
  }

  // excerpt is a comment's Markdown as a line of plain text of at most max characters: its words,
  // without the HTML, the comments, the fences of its code, the targets of its links and images
  // (their text stays) and the marks of its headings, quotes, lists, emphasis and code.
  function excerpt(md, max = EXCERPT_MAX) {
    const text = str(md)
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/^[ \t]*(`{3,}|~{3,}).*$/gm, ' ')
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/<\/?[A-Za-z][^>]*>/g, ' ')
      .replace(/^[ \t]{0,3}(#{1,6}|>|[-*+]|\d{1,9}[.)])[ \t]+/gm, '')
      .replace(/\*\*|__|~~|`/g, '')
      .replace(/(^|\s)[*_](?=\S)/g, '$1').replace(/(\S)[*_](?=\s|$)/g, '$1')
      .replace(/\s+/g, ' ').trim();
    return text.length > max ? text.slice(0, max - 1).trimEnd() + '…' : text;
  }

  // linesOf names a thread's lines: "2–3", "3", '' for a thread on a whole file.
  const linesOf = it => (+it.startLine > 0 && +it.startLine < +it.line ? `${it.startLine}–${it.line}` : +it.line > 0 ? String(it.line) : '');

  // placeOf names where an item is: a thread's file and lines ("api.go:2–3"; the file alone for one on
  // a whole file), else a review's or a comment's kind.
  function placeOf(it) {
    if (it.kind !== THREAD) return it.kind === REVIEW ? 'Review' : 'Comment';
    const name = baseName(it.rel || it.path), lines = linesOf(it);
    return lines ? `${name}:${lines}` : name;
  }

  // chipsOf are an item's chips, [{text, tone, title}]: unresolved, or resolved (a comment hidden on
  // GitHub), outdated, on the base side, on a file the workspace lacks, a review asking for changes,
  // yours or a bot's, and the round the agent got it in (sent, by id, {n, queued}: sentRounds).
  function chipsOf(it, sent = new Map()) {
    const out = [], chip = (text, tone, title = '') => out.push({ text, tone, title });
    if (!it.resolved) chip('Unresolved', 'open');
    else if (it.kind === COMMENT) chip('Hidden', 'ok', 'Hidden on GitHub');
    else chip('Resolved', 'ok', it.kind === REVIEW ? 'Its reviewer approved, asked for changes again or was dismissed since' : 'Resolved on GitHub');
    if (it.outdated) chip('Outdated', 'outdated', 'GitHub shows it on the code of an older commit: it shows where that code is now, else on its old line');
    if (it.side === SIDE_OLD) chip('Base', 'dim', 'On the lines as they were before the change');
    if (it.missing) chip('Not in this workspace', 'warn', `This workspace has no ${str(it.rel || it.path)}`);
    if (it.kind === REVIEW && it.state === CHANGES_REQUESTED) chip('Changes requested', 'bad');
    if (it.mine) chip('Yours', 'dim', 'You wrote it: Send to agent leaves it out unless you tick it');
    else if (it.bot) chip('Bot', 'dim');
    const s = sent.get(it.id);
    if (s) chip(`${s.queued ? 'Queued' : 'Sent'} in round ${s.n}`, 'dim', s.queued ? 'The agent gets it once its session can take that round' : 'The agent got it in that review round');
    return out;
  }

  // ---- walking the feedback

  // byPlace orders threads by file, then by the line their markers show on in workspace ws's editors
  // (lineOf, runsOf(path) giving a file's change runs), a base side one among the others there, then
  // by side.
  const byPlace = (ws, runsOf) => {
    const at = it => lineOf(it, it.rel ? runsOf(ws + '/' + it.rel) : []);
    return (a, b) => byText(str(a.rel || a.path), str(b.rel || b.path)) || at(a) - at(b) || byText(str(a.side), str(b.side));
  };

  // walkList is the feedback Next and Previous walk: the unresolved items others wrote, by PR in the
  // workspace's order, then its threads by file and line as their markers show in workspace ws's
  // editors (byPlace), then its conversation in GitHub's order. [{id, pr (its index), item}].
  function walkList(prs, { ws = '', runsOf = () => [] } = {}) {
    const out = [];
    list(prs).forEach((pr, i) => {
      const items = list(pr && pr.items).filter(open);
      for (const it of [...items.filter(x => x.kind === THREAD).sort(byPlace(ws, runsOf)), ...items.filter(x => x.kind !== THREAD)]) out.push({ id: it.id, pr: i, item: it });
    });
    return out;
  }

  // fileThreads are the threads of a walk (walkList) on files workspace ws has, by path (ws + '/' +
  // rel), each file's ids in the walk's order: what the Changes view counts on a file, and opens first.
  function fileThreads(walk, ws) {
    const out = new Map();
    for (const { item: it } of list(walk)) {
      if (!it || it.kind !== THREAD || it.missing || !it.rel) continue;
      const path = ws + '/' + it.rel;
      if (!out.has(path)) out.set(path, []);
      out.get(path).push(it.id);
    }
    return out;
  }

  // walkStep is the item after (dir 1) or before (dir -1) the one gone to last (id) in a walk,
  // wrapping round; from one not in it, the first or the last. {id, at, wrapped}, null for an empty
  // walk.
  function walkStep(walk, id, dir) {
    if (!walk.length) return null;
    const i = walk.findIndex(w => w.id === id);
    if (i < 0) { const at = dir < 0 ? walk.length - 1 : 0; return { id: walk[at].id, at, wrapped: false }; }
    const at = (i + (dir < 0 ? -1 : 1) + walk.length) % walk.length;
    return { id: walk[at].id, at, wrapped: walk.length > 1 && (dir < 0 ? at > i : at < i) };
  }

  // walkText counts a walk at the item gone to last: "3 of 11", "– of 11" before one, '' for none.
  function walkText(walk, id) {
    if (!walk.length) return '';
    const i = walk.findIndex(w => w.id === id);
    return `${i >= 0 ? (i + 1).toLocaleString() : '–'} of ${walk.length.toLocaleString()}`;
  }

  // ---- the markers in the editors

  // anchorOf is the text a thread's marker looks for in its file: the last ANCHOR_LINES lines of the
  // diff it was left on (its hunk, which GitHub ends at its line) on the new side, their diff marks
  // off; [] for a thread on the base side, whose lines the file has no more, and for one without a
  // diff or whose lines are blank.
  function anchorOf(it) {
    if (it.side === SIDE_OLD) return [];
    const lines = str(it.hunk).split('\n').filter(l => l[0] === ' ' || l[0] === '+').map(l => l.slice(1)).slice(-ANCHOR_LINES);
    return lines.some(l => l.trim()) ? lines : [];
  }

  // lineOf is the 0-based line a thread shows on in its file: GitHub's line (its original line once
  // outdated, as the server answers it); on the base side, the line that line became in the file past
  // its changes (runs: the file's /api/changes runs); for a thread on a whole file, the first.
  function lineOf(it, runs = []) {
    const line = Math.max(0, (+it.line || 1) - 1);
    if (it.side !== SIDE_OLD) return line;
    const rs = list(runs);
    return R.mapLine(rs.map((_, j) => R.runSpan(rs, j)), line, 'original');
  }

  // markersOf are the markers of workspace ws's feedback threads in the editors of their files, by
  // path, as CB.decor.comments takes them: a marker per thread whose file the workspace has, the
  // unresolved ones (with all the resolved ones too), on its line (lineOf, runsOf(path) giving a
  // file's change runs) with the text it looks for near there (anchorOf, within ANCHOR_REACH lines),
  // of kind MARK.open, .outdated or .resolved, its line tinted, by line.
  function markersOf(prs, ws, { all = false, runsOf = () => [] } = {}) {
    const out = new Map();
    for (const pr of list(prs)) {
      for (const it of list(pr && pr.items)) {
        if (!shows(it, all) || it.kind !== THREAD || it.missing || !it.rel) continue;
        const path = ws + '/' + it.rel;
        if (!out.has(path)) out.set(path, []);
        const kind = it.resolved ? MARK.resolved : it.outdated ? MARK.outdated : MARK.open;
        out.get(path).push({ id: it.id, line: lineOf(it, runsOf(path)), kind, anchor: anchorOf(it), reach: ANCHOR_REACH, tint: true });
      }
    }
    for (const marks of out.values()) marks.sort((a, b) => a.line - b.line);
    return out;
  }

  // ---- Send to agent

  // sentRounds maps the PR feedback the review's rounds sent (GET /api/reviews's rounds and their
  // prFeedback ids) to the round each went in last: id → {n, queued}, queued while that round has not
  // reached the agent.
  function sentRounds(rounds) {
    const out = new Map();
    for (const r of list(rounds)) for (const id of list(r && r.prFeedback)) out.set(id, { n: r.n, queued: !r.delivered });
    return out;
  }

  // sendPlan is what Send to agent sends of a workspace's feedback (prs): the unresolved items ticked
  // (picked, a Set of ids; ticked while some are), else every unresolved one others wrote. {ids (those
  // items', which POST /api/reviews/pr-feedback sends: what the confirm counted, never what GitHub
  // has since), ticked, n, prs: [{url, ref, n, more (GitHub has more of its feedback than was read)}], again
  // (how many of them went to the agent in a round before: sent, sentRounds's)}.
  function sendPlan(prs, picked = new Set(), sent = new Map()) {
    const ticked = list(prs).some(pr => list(pr && pr.items).some(it => it && !it.resolved && picked.has(it.id)));
    const take = it => !!it && !it.resolved && (ticked ? picked.has(it.id) : !it.mine);
    const out = { ids: [], ticked, n: 0, prs: [], again: 0 };
    for (const pr of list(prs)) {
      const items = list(pr && pr.items).filter(take);
      if (!items.length) continue;
      out.prs.push({ url: pr.url, ref: refOf(pr.url), n: items.length, more: !!pr.more });
      out.n += items.length;
      out.again += items.filter(it => sent.has(it.id)).length;
      out.ids.push(...items.map(it => it.id));
    }
    return out;
  }

  // pickAll is Select all over some PRs' feedback (prs, GET /api/prs/feedback's): {ids, all, n}: ids
  // the unresolved comments of others, which Select all ticks, as Send to agent sends with none
  // ticked; all whether every one of them is ticked already, when the button deselects every
  // unresolved one of those PRs instead (clear, yours too); n how many it ticks.
  function pickAll(prs, picked = new Set()) {
    const open = list(prs).flatMap(pr => list(pr && pr.items)).filter(it => it && !it.resolved);
    const ids = open.filter(it => !it.mine).map(it => it.id);
    return { ids, all: ids.length > 0 && ids.every(id => picked.has(id)), n: ids.length, clear: open.map(it => it.id) };
  }

  // togglePicks is the ticks once Select all or Deselect all ran over some PRs' feedback (prs): a new
  // set.
  function togglePicks(prs, picked = new Set()) {
    const p = pickAll(prs, picked), out = new Set(picked);
    if (p.all) p.clear.forEach(id => out.delete(id)); else p.ids.forEach(id => out.add(id));
    return out;
  }

  // sendText words a plan for its confirm: {what ("8 comments on worker#7 and web#12"), to (the
  // ticket's Claude session, by its name when it runs in the terminals), note (how a send reaches
  // one that does not: its conversation resumed, or a new one), again (those that went to the agent
  // before), more (the PRs GitHub has more feedback of than was read)}, '' for what there is nothing
  // to say of.
  function sendText(plan, { key = '', session = '' } = {}) {
    const whose = key ? `${key}'s` : "the ticket's", more = plan.prs.filter(p => p.more).map(p => p.ref);
    const again = !plan.again ? '' : plan.again === plan.n ? `${plan.n === 1 ? 'It' : 'All of them'} went to the agent in an earlier round already.`
      : `${plan.again.toLocaleString()} of them went to the agent in an earlier round already.`;
    return {
      what: `${plural(plan.n, 'comment')} on ${andList(plan.prs.map(p => p.ref))}`,
      to: session ? `${session}, ${whose} Claude session` : `${whose} Claude session`,
      note: session ? '' : `No Claude session of ${key || 'the ticket'} runs in Workbench's terminals: sending resumes its conversation, or starts one when it has none.`,
      again,
      more: more.length ? `GitHub has more feedback on ${andList(more)} than Workbench read: only the comments listed here go.` : '',
    };
  }

  // sendOutcome reads POST /api/reviews/pr-feedback's answer, or a refusal with its status, as Submit
  // Review…'s (reviewutil.submitOutcome, a round asking for changes), then the round and how many
  // comments went, and those sent for it left out, resolved since or gone from GitHub.
  function sendOutcome(j, status = 200, { key = '', error = '' } = {}) {
    const o = R.submitOutcome(j, status, { key, error, verdict: R.VERDICT_CHANGES });
    if (!j || !(+j.items > 0)) return o;
    const skipped = list(j.skipped).length;
    const left = skipped ? `; ${plural(skipped, 'comment')} ${skipped === 1 ? 'was' : 'were'} resolved or gone from GitHub since, and left out` : '';
    return { ...o, text: `${o.text} (round ${j.round || '?'}, ${plural(+j.items, 'comment')} from GitHub)${left}` };
  }

  // ---- the PR announcement

  // announcement is the profile's PR announcement: the button's label and tooltip, the toast, the
  // message's header and lines, and the order and the names of the repos, which the server keeps in
  // lower case.
  const announcement = () => P.get().prAnnounce || P.DEFAULTS.prAnnounce;

  // mergeRank is where a repo's PR goes in the message, by its name in lower case: its place in the
  // announcement's order, then the repos of neither list, then those of its last, in their order.
  function mergeRank(repo) {
    const a = announcement(), order = list(a.order), r = repo.toLowerCase(), i = order.indexOf(r), j = list(a.last).indexOf(r);
    return i >= 0 ? i : j >= 0 ? order.length + 1 + j : order.length;
  }

  // repoName is a repo as the message names it ({Repo}): the announcement's name of it, by its name
  // in lower case, else its own, its first letter a capital.
  function repoName(repo) {
    const names = announcement().names || {}, r = repo.toLowerCase();
    return Object.hasOwn(names, r) ? names[r] : repo.charAt(0).toUpperCase() + repo.slice(1);
  }

  // announcePRs are the PRs the PR announcement lists: those a ticket's ledger records (GET
  // /api/prs/workspace's recorded, [{repo, url}]), in merge order (mergeRank), those of one rank by
  // name.
  function announcePRs(ws) {
    return list(ws && ws.recorded).filter(r => r && typeof r.url === 'string' && r.url).map(r => ({ repo: str(r.repo), url: r.url }))
      .sort((a, b) => mergeRank(a.repo) - mergeRank(b.repo) || byText(a.repo, b.repo));
  }

  // announceText is the PR announcement's message of a ticket's PRs: its header, {key} the ticket's ("No
  // ticket" for a no-ticket item) and {title} its title on one line, a blank line, then its line for
  // each of announcePRs, {repo} the repo as recorded, {Repo} as repoName names it and {url} as recorded;
  // '' while the ledger records none.
  function announceText(ws) {
    const prs = announcePRs(ws);
    if (!prs.length) return '';
    const a = announcement(), key = str(ws.key), title = str(ws.title).replace(/\s+/g, ' ').trim();
    return [P.fill(a.header, { key: du.isNoTicketKey(key) ? 'No ticket' : key, title }), '',
      ...prs.map(r => P.fill(a.line, { repo: r.repo, Repo: repoName(r.repo), url: r.url }))].join('\n');
  }

  // announcementButton is the PR announcement's button in a workspace's PRs tool (tool, toolOf's) with
  // the message it copies (text, announceText's): {label, title, disabled}, its tooltip the announcement's
  // tip and the message, or why it is off: the workspace is no ticket's, or its ledger records no PR.
  function announcementButton(tool, text) {
    const a = announcement();
    const why = !tool.ticket ? `${a.label} lists a ticket's PRs: this workspace is no ticket's` : !text ? `No PRs yet: ${tool.key}'s ledger entry records none` : '';
    return { label: a.label, title: why || `${a.tip}\n\n${text}`, disabled: !!why };
  }

  // announcementToast says what copying the PR announcement copied, its n PR links of key.
  const announcementToast = (n, key) => P.fill(announcement().copied, { links: n === 1 ? 'the PR link' : `${n} PR links`, key });

  // ---- Ready for review

  // nameOf names a pull request as gh does, and Ready for review's words: OWNER/REPO#N.
  const nameOf = url => { const r = du.prRef(url); return r.number ? `${r.owner}/${r.repo}#${r.number}` : str(url); };

  // readyOf reports whether a pull request's entry offers Ready for review: an open draft, as its GET
  // /api/prs row (pr) has it, on github.com, which Workbench writes to (POST /api/prs/ready).
  const readyOf = (url, pr) => ON_GITHUB.test(str(url)) && du.prState(pr).key === 'draft';

  // readyText is Ready for review's confirm, which asks first, as GitHub notifies the pull request's
  // reviewers: {question, note}.
  const readyText = url => ({ question: `Mark ${nameOf(url)} ready for review?`, note: 'Its reviewers will be notified.' });

  // readyOutcome reads POST /api/prs/ready's answer, or its refusal with its status: {ok, text,
  // unknown?}, text the toast of a pull request made ready, or found ready already, with what that did
  // to its ticket in Jira (the answer's ticket.text), else why not, in gh's words where gh failed
  // (error: the request's own words); unknown where the request got no answer, which may have gone
  // through all the same, as text says.
  function readyOutcome(j, status, { url = '', error = '' } = {}) {
    const name = nameOf(url), jira = str(j && j.ticket && j.ticket.text);
    if (status === 200 && j) return { ok: true, text: (j.already ? `${name} was ready for review already` : `${name} is ready for review`) + jira };
    if (!status) return { ok: false, unknown: true, text: `Workbench did not answer (${error || 'no answer'}): ${name} may be ready for review all the same; refresh to see` };
    return { ok: false, text: str((j && j.error) || error) || `HTTP ${status}` };
  }

  // ---- answering a thread on GitHub

  // The actions of a review thread's card in the PRs tab, as threadActs names them.
  const THREAD_REPLY = 'reply', THREAD_RESOLVE = 'resolve', THREAD_UNRESOLVE = 'unresolve';

  // threadActs are the buttons a review thread's card has in the PRs tab (POST
  // /api/github/pr/thread/reply and /resolve): Reply on any thread, Resolve on an unresolved one,
  // Unresolve on a resolved one, as card buttons {c, label, title}; none for a review's summary or a
  // conversation comment, with GitHub off, or while a write of the thread runs (busy).
  function threadActs(it, { github = true, busy = false } = {}) {
    if (!github || busy || !it || it.kind !== THREAD) return [];
    return [{ c: THREAD_REPLY, label: 'Reply', title: 'Reply in this thread on GitHub (⌘/Ctrl+Enter sends)' },
      it.resolved ? { c: THREAD_UNRESOLVE, label: 'Unresolve', title: 'Unresolve this thread on GitHub' }
        : { c: THREAD_RESOLVE, label: 'Resolve', title: 'Resolve this thread on GitHub' }];
  }

  // threadBody is what a thread's write sends: the workspace whose tab asks, the pull request, the
  // thread's id, and a reply's text (act reply) or the state to put it in.
  function threadBody(ws, url, it, act, text = '') {
    const base = { ws: str(ws), url: str(url), thread: str(it && it.id) };
    return act === THREAD_REPLY ? { ...base, body: str(text) } : { ...base, resolved: act === THREAD_RESOLVE };
  }

  // threadRoute is the route of a thread's write, after /api/.
  const threadRoute = act => (act === THREAD_REPLY ? 'github/pr/thread/reply' : 'github/pr/thread/resolve');

  // threadOutcome reads a thread write's answer, or its refusal with its status: {ok, text, unknown?},
  // text the toast of a reply sent or a thread resolved or unresolved, else why not, in gh's words
  // where gh failed (error: the request's own words); unknown where the request got no answer, which
  // may have gone through all the same.
  function threadOutcome(j, status, { act = THREAD_REPLY, url = '', error = '' } = {}) {
    const name = nameOf(url);
    const done = { [THREAD_REPLY]: `Replied on ${name}`, [THREAD_RESOLVE]: `Resolved a thread of ${name}`, [THREAD_UNRESOLVE]: `Unresolved a thread of ${name}` };
    if (status === 200 && j) return { ok: true, text: done[act] || done[THREAD_REPLY] };
    if (!status) return { ok: false, unknown: true, text: `Workbench did not answer (${error || 'no answer'}): it may have reached GitHub all the same; get ${name}'s feedback again to see` };
    return { ok: false, text: str((j && j.error) || error) || `HTTP ${status}` };
  }

  // sendKey reports whether a key sends a reply being written: ⌘+Enter, or Ctrl+Enter.
  const sendKey = e => !!e && e.key === 'Enter' && (!!e.metaKey || !!e.ctrlKey) && !e.altKey && !e.shiftKey;

  // ---- words

  // ago words a time for a list: "just now", "5 min ago", "3 h ago", "2 d ago", else its date.
  function ago(at, now = Date.now()) {
    const t = Date.parse(str(at)), d = now - t;
    if (!(d >= 0)) return '';
    if (d < MS.minute) return 'just now';
    if (d < MS.hour) return `${Math.floor(d / MS.minute)} min ago`;
    if (d < MS.day) return `${Math.floor(d / MS.hour)} h ago`;
    return d < MS.week ? `${Math.floor(d / MS.day)} d ago` : new Date(t).toLocaleDateString();
  }

  // budgetText says GitHub's budget is low, as GET /api/prs/feedback reports it, and when reads go
  // on (hhmm words a time); '' while it is not.
  function budgetText(rate, hhmm = at => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })) {
    if (!rate || !rate.low) return '';
    return `GitHub's budget for gh's account is nearly spent (${(+rate.remaining || 0).toLocaleString()} points left): feedback is read again after ${rate.resetAt ? hhmm(rate.resetAt) : 'it resets'}`;
  }

  return {
    THREAD, REVIEW, COMMENT, LAYER, MARK, ANCHOR_REACH, toolOf, groupsOf, chunks, mergeFeedback, refOf, prFacts, reviewOf, ciOf, mergeOf, threadsOf, feedbackGroups, feedbackCount,
    excerpt, placeOf, chipsOf, walkList, fileThreads, walkStep, walkText, anchorOf, lineOf, markersOf, sentRounds, sendPlan, pickAll, togglePicks, sendText, sendOutcome, ago, budgetText, webURL,
    announcePRs, announceText, announcementButton, announcementToast, nameOf, readyOf, readyText, readyOutcome,
    THREAD_REPLY, THREAD_RESOLVE, THREAD_UNRESOLVE, threadActs, threadBody, threadRoute, threadOutcome, sendKey,
  };
})();

if (typeof module !== 'undefined') module.exports = prsutil;
