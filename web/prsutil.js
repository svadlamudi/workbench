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
  const EXCERPT_MAX = 360;  // characters of a comment its row in the list holds: the row cuts it to its width, and a 2560 pane has room for these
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
  // {on, offered, n, title, prs, ticket, key, session}: on while the workspace has pull requests;
  // offered, its strip button there, for a workspace with pull requests and for every ticket's or
  // no-ticket item's space, which has none yet until a branch of it opens one (the button is where
  // they will show, so the tool never seems lost); titled "PRs: <n>", "PRs: none yet" with none;
  // ticket for a ticket's or a no-ticket item's space, whose Claude session Send to agent reaches,
  // session its name ('' while it has none: a send resumes the ticket's conversation, or starts one).
  function toolOf(ws) {
    const prs = list(ws && ws.prs).filter(du.isPRURL), ticket = !!ws && ws.kind === WS_TICKET;
    return { on: prs.length > 0, offered: prs.length > 0 || ticket, n: prs.length, title: prs.length ? `PRs: ${prs.length}` : 'PRs: none yet', prs, ticket, key: str(ws && ws.key), session: str(ws && ws.session) };
  }

  // glanceOf is a workspace's PRs at a glance, the strip button's dot and the words its tooltip adds
  // to the count: {tone, words}. Each PR is what is known of it without asking GitHub: its details as
  // the pane read them (row), else the inbox's row of it (inbox: its checks, review decision and
  // whose turn it is), else the ledger's (state and CI). Colour only where it asks for attention, in
  // the app's fixed meanings: fail where a PR's checks fail, you where changes are requested or the
  // inbox says the next move is yours, done where every open PR is approved with its checks green
  // (or none) and no draft; neutral otherwise, and for a PR nothing is known of yet.
  const GLANCE = { fail: 'fail', you: 'you', done: 'done' };
  function glanceOf(prs) {
    const rows = list(prs).map(p => {
      const r = { ...((p && p.inbox) || {}), ...((p && p.row) || {}) }, decision = str(r.reviewDecision);
      return { known: !!(p && (p.row || p.inbox)), state: str(r.state).toUpperCase() || 'OPEN', checks: str(r.checks), draft: !!r.draft,
        changes: decision === CHANGES_REQUESTED, approved: decision === 'APPROVED' || r.approved === true, you: !!(p && p.inbox && p.inbox.turn === 'you') };
    });
    const open = rows.filter(r => r.state === 'OPEN'), failing = open.filter(r => r.checks === 'red').length;
    const needs = open.filter(r => r.checks !== 'red' && (r.changes || r.you)).length;
    const ready = open.length > 0 && open.every(r => r.known && r.approved && !r.draft && r.checks !== 'red' && r.checks !== 'running');
    const merged = rows.length > 0 && rows.every(r => r.state === 'MERGED');
    const words = [failing ? `${failing} failing` : '', needs ? `${needs} need${needs === 1 ? 's' : ''} you` : '',
      !failing && !needs && ready ? (open.length === 1 ? 'ready to merge' : 'all ready to merge') : '', merged ? (rows.length === 1 ? 'merged' : 'all merged') : ''].filter(Boolean).join(' · ');
    return { tone: failing ? GLANCE.fail : needs ? GLANCE.you : ready ? GLANCE.done : '', words };
  }

  // glanceTip is the strip button's tooltip: "PRs: 2 · 1 failing", what the glance says after the
  // count, else what the summary line adds to it ("PRs: 2 · CI 1/2"); "PRs: none yet" with none.
  const glanceTip = (tool, glance, line) => (tool.n && glance && glance.words ? `${tool.title} · ${glance.words}` : stripTip(tool.title, line));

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
  // decisionWord is a review decision as the pane says it: GitHub's "Review required" is "Not
  // approved yet", the same word on a row, the tab and a PR's facts (W58-8)
  const decisionWord = text => (text === DECISION.REVIEW_REQUIRED.text ? 'Not approved yet' : text);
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

  // EMOJI are the :codes: bots write most, as the characters GitHub shows for them. emojiText puts
  // the characters in a comment's text (a code it does not know stays as written), so neither a row's
  // first words nor its body print ":white_check_mark:".
  const EMOJI = { white_check_mark: '✅', heavy_check_mark: '✔️', x: '❌', warning: '⚠️', rotating_light: '🚨', rocket: '🚀', tada: '🎉', '+1': '👍', thumbsup: '👍', '-1': '👎', thumbsdown: '👎', eyes: '👀', bug: '🐛',
    information_source: 'ℹ️', memo: '📝', robot: '🤖', fire: '🔥', bulb: '💡', zap: '⚡', lock: '🔒', hourglass: '⌛', red_circle: '🔴', green_circle: '🟢', yellow_circle: '🟡', large_blue_circle: '🔵', white_circle: '⚪',
    chart_with_upwards_trend: '📈', chart_with_downwards_trend: '📉', mag: '🔍', sparkles: '✨', construction: '🚧', question: '❓', exclamation: '❗', test_tube: '🧪', package: '📦', no_entry: '⛔', stopwatch: '⏱️', arrow_up: '⬆️', arrow_down: '⬇️', arrow_right: '➡️', arrow_left: '⬅️',
    heavy_minus_sign: '➖', heavy_plus_sign: '➕', orange_circle: '🟠', black_circle: '⚫', blue_circle: '🔵', purple_circle: '🟣', checkered_flag: '🏁', pushpin: '📌', key: '🔑', wrench: '🔧', hammer: '🔨', recycle: '♻️', book: '📖', link: '🔗', clock: '🕐', star: '⭐', boom: '💥', no_entry_sign: '🚫', white_large_square: '⬜', black_large_square: '⬛', point_right: '👉', pray: '🙏', clap: '👏', thinking: '🤔', smile: '😄', slightly_smiling_face: '🙂', wave: '👋', heart: '❤️' };
  // emojiText puts the character where a GitHub emoji code stands (":white_check_mark:") and takes out
  // a code it has no character for, so none shows as text; code spans and fences keep theirs, and a
  // time (12:30:45) or an address is no code (a letter leads it, no colon, word or slash beside it).
  const EMOJI_CODE = /(?<![:\w/])(:)([a-z0-9_+-]{1,40}):(?![:\w/])/g;
  const CODE_PARTS = /(^[ \t]*(?:`{3,}|~{3,})[^\n]*\n[\s\S]*?^[ \t]*(?:`{3,}|~{3,})[ \t]*$|`[^`\n]+`)/gm;
  const emojiText = md => str(md).split(CODE_PARTS).map((part, i) => (i % 2 ? part
    : str(part).replace(EMOJI_CODE, (m, c, k) => (Object.prototype.hasOwnProperty.call(EMOJI, k) ? EMOJI[k] : /[a-z]/.test(k) ? '' : m)))).join('');

  // excerpt is a comment's Markdown as a line of plain text of at most max characters: its words,
  // without the HTML, the comments, the fences of its code, the targets of its links and images
  // (their text stays), the emoji codes it has no character for and the marks of its headings, quotes, lists, emphasis and code.
  // prose is a comment's Markdown without what is no sentence of it: its tables, rules and HTML
  // comments. tableHead is its first table's header cells, for a comment that is only a table.
  const TABLE_ROW = /^[ \t]*\|.*\|[ \t]*$/, TABLE_RULE = /^[ \t]*\|?[ \t]*:?-{2,}:?[ \t]*(\|[ \t]*:?-{2,}:?[ \t]*)*\|?[ \t]*$/;
  const ruleAt = (lines, i) => /\|/.test(lines[i] || '') && TABLE_RULE.test(lines[i] || '');
  function prose(md) {
    const lines = str(md).replace(/<!--[\s\S]*?-->/g, ' ').split('\n');
    return lines.filter((l, i) => !(TABLE_ROW.test(l) || ruleAt(lines, i) || (/\|/.test(l) && ruleAt(lines, i + 1))) && !/^[ \t]*([-*_][ \t]*){3,}$/.test(l))
      .join('\n');
  }
  function tableHead(md) {
    const lines = str(md).split('\n'), at = lines.findIndex((l, i) => /\|/.test(l) && ruleAt(lines, i + 1));
    return at < 0 ? '' : lines[at].split('|').map(c => c.trim()).filter(Boolean).join(' · ');
  }
  // excerpt is a comment's first words as a line: its prose (plainText), a table never standing in
  // for a sentence; a comment that is only a table says "table: " and its header cells.
  function excerpt(md, max = EXCERPT_MAX) {
    const said = plainText(prose(md), max);
    if (said) return said;
    const head = tableHead(md), t = head ? `table: ${plainText(head, max)}` : plainText(md, max);
    return t.length > max ? t.slice(0, max - 1).trimEnd() + '…' : t;
  }
  function plainText(md, max = EXCERPT_MAX) {
    const text = emojiText(md).replace(/(?<![:\w]):[a-z0-9_+-]{2,40}:(?![:\w])/g, ' ')
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/^[ \t]*\|?[ \t]*:?-{2,}:?[ \t]*(\|[ \t]*:?-{2,}:?[ \t]*)*\|?[ \t]*$/gm, ' ')
      .replace(/^[ \t]*\|(.*)\|[ \t]*$/gm, (m, row) => row.split('|').map(c => c.trim()).filter(Boolean).join(' · '))
      .replace(/^[ \t]*(`{3,}|~{3,}).*$/gm, ' ')
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/<\/?[A-Za-z][^>]*>/g, ' ')
      .replace(/^[ \t]{0,3}(#{1,6}|>|[-*+]|\d{1,9}[.)])[ \t]+/gm, '')
      .replace(/\*\*|__|~~|`/g, '')
      .replace(/(^|\s)[*_](?=\S)/g, '$1').replace(/(\S)[*_](?=\s|$|[.,;:!?)])/g, '$1')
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
    else if (machine(it)) chip('Bot', 'dim', it.bot ? '' : 'A report a tool generated, posted from a person\'s account');
    const s = sent.get(it.id);
    if (s) chip(`${s.queued ? 'Queued' : 'Sent'} in round ${s.n}`, 'dim', s.queued ? 'The agent gets it once its session can take that round' : 'The agent got it in that review round');
    return out;
  }

  // fbShared is what a PR's rows all share, said once on its head line instead of on each row
  // (Z6-29): the round they went in ("Sent in round 1", of sentRounds' {n, queued} by id) and their
  // author; '' for what two rows or more do not all share.
  function fbShared(items, sent = new Map()) {
    const rows = list(items);
    if (rows.length < 2) return { round: '', author: '' };
    const roundOf = it => { const s = sent.get(it.id); return s && !s.queued ? `Sent in round ${s.n}` : ''; };
    const one = f => { const all = new Set(rows.map(f)); return all.size === 1 ? [...all][0] : ''; };
    return { round: one(roundOf), author: one(it => str(it.author)) };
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
  // With none ticked it takes what the list shows to act on: the bot reports that ask nothing, folded
  // as "9 bot reports, no action" (botReports, with the triage overrides), are not sent, so the
  // button's count is what goes and what shows.
  function sendPlan(prs, picked = new Set(), sent = new Map(), overrides = {}) {
    const ticked = list(prs).some(pr => list(pr && pr.items).some(it => it && !it.resolved && picked.has(it.id)));
    const take = it => !!it && !it.resolved && (ticked ? picked.has(it.id) : !it.mine && !noAction(it, overrides));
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
  // tip and the message, or why it is off: the workspace is no ticket's, or its ledger records no PR,
  // which beside PRs GitHub lists (tool.n) says they are not recorded on the ticket yet, and how they
  // get there.
  function announcementButton(tool, text) {
    const a = announcement(), n = tool.n || 0;
    const unrecorded = `${n === 1 ? 'Its pull request is' : `Its ${n} pull requests are`} on GitHub but not recorded on ${tool.key} yet: ${a.label} copies the PRs its ledger entry records, which its session records as it opens them`;
    const why = !tool.ticket ? `${a.label} lists a ticket's PRs: this workspace is no ticket's` : text ? '' : n ? unrecorded : `No PRs yet: ${tool.key}'s ledger entry records none`;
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

  // budgetText says GitHub's budget is low, as GET /api/prs/feedback reports it, and when reads go
  // on (hhmm words a time); '' while it is not.
  function budgetText(rate, hhmm = at => (typeof paneutil !== 'undefined' ? paneutil : require('./paneutil.js')).clock(at)) {
    if (!rate || !rate.low) return '';
    return `GitHub's budget for gh's account is nearly spent (${(+rate.remaining || 0).toLocaleString()} points left): feedback is read again after ${rate.resetAt ? hhmm(rate.resetAt) : 'it resets'}`;
  }

  // ---- ship stages: PRs open, PR feedback, merge (the PRs pane maximized for a ticket's space)

  // CI_MARK is a CI state as one mark: green ✓, running ◌, red ✕, none –.
  const CI_MARK = { green: '✓', running: '◌', red: '✕', none: '–' };

  // repoOf is a PR's repo name, in lower case, as the merge order ranks it.
  const repoOf = url => str(du.prRef(url).repo).toLowerCase();

  // mergeOrder is the PRs in merge order (mergeRank, then by repo and number).
  function mergeOrder(urls) {
    return list(urls).slice().sort((a, b) => mergeRank(repoOf(a)) - mergeRank(repoOf(b)) || byText(repoOf(a), repoOf(b)) || du.prRef(a).number - du.prRef(b).number);
  }

  // chainOf is the merge-order chain: [{url, ref, label}] with label "1. api", and its text.
  function chainOf(urls) {
    const steps = mergeOrder(urls).map((url, i) => ({ url, ref: refOf(url), label: `${i + 1}. ${du.prRef(url).repo || refOf(url)}` }));
    return { steps, text: steps.map(s => s.label).join(' → ') };
  }

  // shipRow is a PR's row of the ship pages: {url, ref, title, ci: {key, mark, text}, state: {key,
  // label}, approved, merged, draft}, from its details (GET /api/prs's row; null before GitHub was read).
  // inbox is its row of GET /api/inbox and inboxAt that inbox's fetchedAt: its reasons hold the PR,
  // but where the details were read from GitHub after it and say otherwise of its checks, review or
  // merge state (inboxBehind) only those the details cannot say (unanswered threads, a new comment, an
  // approval of an older commit): of the rest the details are the newer word.
  function shipRow(url, row, { inbox = null, inboxAt = '', words = null } = {}) {
    const r = row || {}, f = prFacts(r);
    const ib = inboxBehind(inbox, inboxAt, r) ? { ...inbox, reasons: list(inbox && inbox.reasons).filter(x => !x || !STATE_CODES.has(x.code)) } : inbox;
    // draft is the flag: its row says so, or (an open PR) the server holds it as one
    const live = f.state.key !== 'merged' && f.state.key !== 'closed';
    return { url, ref: refOf(url), title: str(r.title), ci: { key: f.ci.key, mark: CI_MARK[f.ci.key], text: f.ci.text }, state: f.state,
      approved: r.reviewDecision === 'APPROVED' || (!str(r.reviewDecision) && list(r.reviewers).some(x => x && x.state === 'APPROVED')),
      changes: r.reviewDecision === CHANGES_REQUESTED,
      base: f.merge ? (f.merge.tone === 'bad' ? 'conflict' : 'behind') : '', merged: f.state.key === 'merged',
      draft: f.state.key === 'draft' || (live && list(ib && ib.reasons).some(x => x && x.code === DRAFT_CODE)), read: !!row,
      held: serverHeld(ib, words) };
  }

  // inboxBehind says the inbox was read from GitHub before the PR's details were (the inbox is read
  // every 5 minutes while Home does not show, the details as the pane shows and while CI runs), and
  // the PR has changed since: its checks, review decision, merge state, state or draft. Without both
  // times the inbox stands. STATE_CODES are its reasons the details read too.
  const STATE_CODES = new Set(['ready-to-merge', 'waiting-review', 'checks-running', 'checks-red', 'conflict', 'behind', 'changes-requested', 'draft']);
  const STATE_FACTS = ['checks', 'reviewDecision', 'mergeState', 'state', 'draft'];
  function inboxBehind(inbox, inboxAt, row) {
    const ib = Date.parse(str(inboxAt)), at = Date.parse(str(row && row.fetchedAt));
    return !!inbox && ib > 0 && at > 0 && at > ib && STATE_FACTS.some(k => k in inbox && k in row && str(inbox[k]) !== str(row[k]));
  }

  // serverHeld is what the server says keeps a PR from merging: its row of GET /api/inbox (the
  // user's open PRs, which Home's ladder reads) carries reasons, ready-to-merge alone when it can
  // merge. '' ready, the first reason in words when held (words is todayutil.reasonChips, which words
  // a row's codes; without it the code itself), null when the inbox does not list the PR: then
  // waitsOn's own rule answers. A draft is held whatever else its reasons say (GitHub merges no
  // draft; a server from before that rule said an approved green draft was ready to merge).
  const READY_CODE = 'ready-to-merge', DRAFT_CODE = 'draft';
  function serverHeld(row, words) {
    const reasons = list(row && row.reasons).filter(x => x && x.code), draft = reasons.find(y => y.code === DRAFT_CODE);
    if (!row || !reasons.length) return null;
    if (!draft && reasons.some(x => x.code === READY_CODE)) return '';
    const x = draft || reasons[0], chip = typeof words === 'function' ? list(words(row)).find(c => c && c.code === x.code) : null;
    return str(chip && chip.text) || str(x.code).replace(/-/g, ' ');
  }

  // ledgerRow is a PR's row as its ticket's ledger records it (GET /api/dashboard's
  // tickets[].repos[].pr), for the pane and the ship pages while GitHub is off: its state and CI, no
  // title or review; null when the ledger has none.
  function ledgerRow(ticket, url) {
    const r = list(ticket && ticket.repos).find(x => x && x.pr && x.pr.url === url);
    return r ? { url, state: str(r.pr.state).toUpperCase(), checks: str(r.pr.ci), title: '', ledger: true } : null;
  }

  // readyBatch is what "Ready for review" marks: the drafts, in merge order.
  const readyBatch = rows => list(rows).filter(openDraft).map(r => r.url);

  // readyBatchText is its menu item's title: what it does past the words, that GitHub notifies the
  // reviewers.
  const readyBatchText = urls => `GitHub notifies the reviewers of ${list(urls).map(refOf).join(', ')}. Jira moves to code review once all are ready.`;

  // readyAllHold is Ready for review for all as a hold (CB.notify.hold): its words, counting, done and
  // the lead of a failure (whose rest is the route's "1 of 2 marked · api#12: closed", or one draft's
  // why alone, after "Not marked ready"), the
  // PRs it names, and its one request, POST /api/prs/ready-all with the workspace and its drafts in
  // merge order.
  function readyAllHold(urls, ws) {
    const all = list(urls), what = all.length === 1 ? refOf(all[0]) : plural(all.length, 'draft');
    return {
      text: `Marking ${what} ready for review`, done: `Marked ${what} ready for review`, failed: all.length === 1 ? 'Not marked ready' : 'Not all marked ready', also: all.length > 1 ? all.map(refOf).join(', ') : '',
      commit: { method: 'POST', url: '/api/prs/ready-all', body: { ws: str(ws), prs: all.map(u => { const r = du.prRef(u); return { repo: `${r.owner}/${r.repo}`, number: r.number }; }) } },
    };
  }

  // waitsOn is what keeps one PR from merging, in a few words; '' once it can (or is merged). The
  // server's own answer where there is one (r.held, serverHeld: the reasons of GET /api/inbox, which
  // Home's ladder reads, so the two cannot disagree). Below it is the fallback for a PR the inbox does
  // not list (not the user's, GitHub's inbox off or not read yet): the same rule as the server's
  // ready-to-merge (internal/github/inbox.go), kept here by hand: approved, its checks green or none
  // at all, nothing red or still running, no conflict with its base and not behind it, open, no draft.
  // It answers too where the inbox was read before the details (shipRow's inboxBehind).
  function waitsOn(r) {
    if (!r || r.merged) return '';
    if (typeof r.held === 'string') return r.held;
    if (!r.read) return 'not read from GitHub yet';
    if (r.draft) return 'a draft';
    if (r.state.key !== 'open') return str(r.state.label || r.state.key).toLowerCase() || 'not open';
    if (r.base === 'conflict') return 'conflicts with its base';
    if (r.ci.key === 'red') return 'checks failing';
    if (r.ci.key === 'running') return 'checks still running';
    if (r.changes) return 'changes requested';
    if (!r.approved) return 'not approved yet';
    return r.base === 'behind' ? 'behind its base' : '';
  }
  // mergeChip is a PR's one word in the Merge tab: Merged, Approved once it can merge (Ready where the
  // server says it can though no approval is on the pane's own row), else what
  // holds it ("Changes requested"), never a bare "Open". {label, tone}.
  const HELD_BAD = /changes requested|failing|conflict/i;
  function mergeChip(r, { merged = false } = {}) {
    if (merged || (r && r.merged)) return { label: 'Merged', tone: 'merged' };
    const held = waitsOn(r);
    if (!held) return { label: r && r.approved === false ? 'Ready' : 'Approved', tone: 'approved' };
    // a draft is "Draft" as on its row in Pull requests (Z6-23), not "A draft"
    if (held === 'a draft') return { label: 'Draft', tone: 'draft' };
    return { label: held[0].toUpperCase() + held.slice(1), tone: HELD_BAD.test(held) ? 'bad' : /draft/i.test(held) ? 'draft' : 'held' };
  }
  // mergeable says every PR can merge or is merged already: "Merge N in order".
  const mergeable = rows => list(rows).length > 0 && list(rows).every(r => !waitsOn(r));
  // waitLine names what the merge waits on: the first PR held back and why, then how many more.
  function waitLine(rows) {
    const held = list(rows).filter(r => waitsOn(r));
    return held.length ? `waits on ${held[0].ref}: ${waitsOn(held[0])}${held.length > 1 ? `, and ${held.length - 1} more` : ''}` : '';
  }

  // TRIAGE are the PR feedback marks, in the order the page sorts them (who has to act first).
  const TRIAGE = {
    decision: { label: 'Decision needed', side: 'needs your call', order: 0 },
    agent: { label: 'For the agent', side: 'agent can fix', order: 1 },
    fyi: { label: 'FYI', side: 'no action', order: 2 },
  };

  // triageOf marks a feedback item: a question to you or "should we" is a decision; a change asked for,
  // a request or a CI failure is the agent's; an approval, praise or nit-free remark is FYI. overrides
  // (url → mark, prs.triage.<url> in the browser) win.
  // machine is a report a tool generated, whoever's account posted it (r15fable-3): a bot author, or
  // a report (not a thread on a line) whose body has two of a generated report's marks: it leads with
  // a status icon or emoji code, holds a Markdown table, a hidden HTML marker, a <details> block or a
  // heading. One of them alone is a person writing.
  const GEN_MARKS = [/^\s*(?::[a-z0-9_+-]+:|[\u2705\u274C\u26A0\u2714\u2716]|[\u{1F534}-\u{1F535}\u{1F7E0}-\u{1F7EB}\u{1F6A8}])/u, /^\s*\|.*\|\s*$\n^\s*\|?\s*:?-{3,}/m, /<!--[\s\S]*?-->/, /<details\b/i, /^#{1,4}\s+\S/m];
  const generated = body => GEN_MARKS.filter(re => re.test(str(body))).length >= 2;
  const machine = it => !!it && (!!it.bot || (it.kind !== THREAD && generated(it.body)));
  // headline is a report's first line as words: its emoji codes, icons and Markdown marks gone
  const headline = body => {
    const line = str(body).split('\n').map(l => l.trim()).find(l => l && !/^[|<]/.test(l)) || '';
    const words = line.replace(/:[a-z0-9_+-]+:/g, ' ').replace(/[\u{1F300}-\u{1FAFF}\u2600-\u27BF]/gu, ' ').replace(/[#*_`>]/g, ' ').replace(/\s+/g, ' ').trim();
    return words.length > 60 ? `${words.slice(0, 59)}…` : words;
  };
  function triageOf(item, overrides = {}) {
    const it = item || {}, o = overrides && overrides[str(it.url)];
    if (TRIAGE[o]) return o;
    const body = str(it.body).trim();
    if (it.resolved || it.state === 'APPROVED') return 'fyi';
    // a bot's report (not a thread on a line) asks nothing unless it asks for changes or says that
    // something failed: "0 failed" and the like are not a failure
    if (machine(it) && it.kind !== THREAD) return str(it.state).toUpperCase() === CHANGES_REQUESTED || BOT_FAIL.test(body.replace(BOT_NO_FAIL, '')) ? 'agent' : 'fyi';
    if (/\bshould (we|it|this)\b|\bwhat do you think\b|\bwhy (not|do|does|did)\b|\bfeels like\b|\bdo we (want|need)\b|\?\s*$/i.test(body)) return 'decision';
    if (str(it.state).toUpperCase() === CHANGES_REQUESTED || /^nit\b|\bplease\b|\bextract\b|\brename\b|\bmove\b|\bremove\b|\bfix\b|\buse\b|\badd\b|\blint\b|\bfail(ed|ing)?\b/i.test(body)) return 'agent';
    // an open thread on a line is a change someone asked for unless its words are only praise or thanks
    if (it.kind === THREAD && !PRAISE.test(body)) return 'agent';
    return 'fyi';
  }
  const BOT_FAIL = /\b(?:fail(?:ed|ing|ure|ures)?|errors?|broken|blocked)\b|❌|🔴|🚨|:x:|:red_circle:|:rotating_light:/i;
  const BOT_NO_FAIL = /\b(?:0|no|zero)\s+(?:fail\w*|errors?)\b/gi;
  const PRAISE = /^\s*(?:lgtm|looks good|nice|neat|great|good (?:catch|call|one)|thanks|thank you|love (?:it|this)|\+1|👍|🎉)[^?]*$/i;

  // triaged are the open feedback items of others, each with its mark and its PR, sorted by who has to
  // act: decisions, then the agent's, then FYI, oldest first within each.
  function triaged(prs, overrides = {}) {
    const out = [];
    for (const pr of list(prs)) for (const it of list(pr && pr.items)) {
      if (!it || it.mine || it.resolved) continue;
      out.push({ ...it, pr: str(pr.url), ref: refOf(pr.url), triage: triageOf(it, overrides) });
    }
    return out.sort((a, b) => TRIAGE[a.triage].order - TRIAGE[b.triage].order || byText(str(a.at), str(b.at)));
  }

  // ---- the merge run (D16): the server merges one PR at a time (POST /api/tickets/merge); these read
  // the run it answers with (GET /api/tickets/merge?key=)

  // runStatus is a run's state: '' with no run, else done, failed, paused or running.
  const runStatus = run => (!run ? '' : run.done ? 'done' : run.failed ? 'failed' : run.paused ? 'paused' : 'running');

  // newlyMerged are the PRs (url and owner/repo) a run's steps read merged that the run seen before
  // (was; null for none) did not (C5).
  const newlyMerged = (was, run) => list(run && run.steps)
    .filter(s => s && s.state === 'merged' && !list(was && was.steps).some(w => w && w.url === s.url && w.state === 'merged'))
    .map(s => ({ url: s.url, repo: `${du.prRef(s.url).owner}/${du.prRef(s.url).repo}` }));

  // runRow is a PR's step of the run, {state, text}, or null when the run has no step for it.
  function runRow(run, url) {
    const s = list(run && run.steps).find(x => x && x.url === url);
    if (!s) return null;
    const text = { merged: 'merged', merging: 'merging…', 'waiting-ci': str(s.detail) || 'waiting for CI', failed: str(s.detail) || 'failed' }[s.state];
    return { state: s.state, text: text || (s.detail === 'paused' ? 'paused' : 'queued') };
  }

  // runSummary is the run's one line: Merging 2 of 3, Paused at 2 of 3 (… when Workbench restarted, for
  // a run a restart cut off: A-02), Stopped at 2 of 3, Merged all 3.
  function runSummary(run) {
    const steps = list(run && run.steps), merged = steps.filter(s => s.state === 'merged').length, status = runStatus(run);
    if (!steps.length) return '';
    if (status === 'done') return `Merged all ${steps.length}`;
    const at = `${Math.min(merged + 1, steps.length)} of ${steps.length}`;
    if (status === 'paused') return `Paused at ${at}${run.pausedBy === 'restart' ? ' when Workbench restarted' : ''}`;
    return status === 'failed' ? `Stopped at ${at}` : `Merging ${at}`;
  }

  // cycleOf is a ticket's cycle for the chips and Stats: days from started to completed (or now),
  // review rounds (sent, the number the Rounds pane lists, where the caller has it; else the
  // dashboard's count), PRs merged of opened.
  // roundsSent counts a ticket's review rounds sent (the dashboard's review {round, drafts}): the round
  // being drafted is not sent yet.
  const roundsSent = r => Math.max(0, +((r && r.round) || 0) - (r && +r.drafts > 0 ? 1 : 0));

  function cycleOf(t, now = Date.now(), sent = null) {
    const start = Date.parse(str(t && t.started)), end = Date.parse(str(t && t.completed)) || now;
    const days = Number.isNaN(start) ? null : Math.max(1, Math.round((end - start) / MS.day));
    const rounds = sent != null ? Math.max(0, +sent || 0) : roundsSent(t && t.review);
    const repos = list(t && t.repos).filter(r => r && r.pr), merged = repos.filter(r => str(r.pr.state).toUpperCase() === 'MERGED' || r.pr.mergedAt).length;
    const chips = [days != null ? `Cycle: ${plural(days, 'day')}` : '', rounds ? plural(rounds, 'round') : '', repos.length ? `${merged} of ${plural(repos.length, 'PR')} merged` : ''].filter(Boolean);
    return { days, rounds, prs: repos.length, merged, allMerged: repos.length > 0 && merged === repos.length, chips };
  }

  // ---- the pane's rows and words (D39, D42: the one pane anatomy, drawn by prs.js with paneutil.js)

  const CI_GLYPH = { green: 'ok', red: 'fail', running: 'run', none: 'open' };
  // ciGlyph is the state glyph of a PR's checks: ok, fail, run, or open with none.
  const ciGlyph = key => CI_GLYPH[key] || 'open';
  const live = f => !!f && (f.state.key === 'open' || f.state.key === 'draft');

  // rowWord is the one word at the right of a PR's row, from its facts (prFacts): what most needs
  // saying, {text, tone}: red while a check fails or it conflicts (fail), blue while CI runs (run),
  // else where its review stands, in plain words.
  function rowWord(f) {
    if (!f) return { text: '', tone: '' };
    if (!live(f)) return { text: f.state.label, tone: '' };
    if (f.ci.key === 'red') return { text: f.ci.failing.length ? f.ci.text : 'CI failing', tone: 'fail' };
    if (f.merge && f.merge.tone === 'bad') return { text: 'Conflicts', tone: 'fail' };
    if (f.ci.key === 'running') return { text: 'CI running', tone: 'run' };
    if (f.review.text) return { text: decisionWord(f.review.text), tone: '' };
    if (f.merge) return { text: 'Behind', tone: '' };
    return { text: f.ci.key === 'green' ? 'CI passing' : '', tone: '' };
  }

  // rowState is a PR's row as one value (D-panesB-8): its glyph (st), its one word and that word's
  // tone, from its facts (prFacts) and its ship row (shipRow). The word is the Merge tab's
  // (mergeChip: the server's reason where the inbox lists the PR) once nothing red, conflicting,
  // running or draft says more, so a green tick never stands beside a word that waits.
  const YOURS_HELD = /unanswered|new comment|changes requested/i;
  function rowState(f, ship) {
    if (!f) return { st: 'open', text: '', tone: '' };
    if (f.state.key === 'merged') return { st: 'ok', text: 'Merged', tone: '' };
    if (f.state.key === 'closed') return { st: 'none', text: 'Closed', tone: '' };
    if (f.ci.key === 'red') return { st: 'fail', text: f.ci.failing.length ? f.ci.text : 'CI failing', tone: 'fail' };
    if (f.merge && f.merge.tone === 'bad') return { st: 'fail', text: 'Conflicts', tone: 'fail' };
    if (f.ci.key === 'running') return { st: 'run', text: 'CI running', tone: 'run' };
    if (f.state.key === 'draft') return { st: 'draft', text: 'Draft', tone: '' };
    const chip = ship ? mergeChip(ship) : null;
    if (chip && chip.tone === 'approved') return { st: 'ok', text: chip.label, tone: '' };
    if ((ship && ship.changes) || f.review.text === DECISION.CHANGES_REQUESTED.text) return { st: 'you', text: 'Changes requested', tone: 'you' };
    // a reviewer's words waiting on an answer are the owner's to do (Z6-18)
    if (chip && ship && typeof ship.held === 'string' && YOURS_HELD.test(ship.held)) return { st: 'you', text: chip.label, tone: 'you' };
    return { st: 'wait', text: chip ? chip.label : decisionWord(f.review.text), tone: '' };
  }

  // openThreads is the unresolved review threads of the PRs read (their GET /api/prs rows, null for
  // one not read), summed; null when none is read.
  function openThreads(rows) {
    const read = list(rows).filter(Boolean);
    return read.length ? read.reduce((n, r) => n + (+(r.threads && r.threads.unresolved) || 0), 0) : null;
  }

  // stages are the PRs pane's three stage tabs (D-panesB-10): [{id, st, count}] for prs, feedback and
  // merge, from the ship rows in merge order and the open threads (null unknown). A stage done is ok;
  // the first not done carries you (yours to do) or wait (a reviewer's or CI's), the ones after it ''.
  const STAGE_TIPS = { ok: 'Done', you: 'Yours to do', wait: 'Waits on a reviewer or CI', open: 'Not yet', fail: 'Failing' };
  function stages({ rows = [], open = null } = {}) {
    const rs = list(rows), n = rs.length, merged = rs.filter(r => r.merged).length, left = rs.filter(r => !r.merged), threads = +open > 0 ? +open : 0;
    // a stage is never done while a PR in it fails CI: the PRs stage says fail until CI is green again
    const red = left.some(r => r.ci && r.ci.key === 'red');
    const prsDone = n > 0 && !red && rs.every(r => r.read && !r.draft);
    const allMerged = n > 0 && merged === n;
    const fbDone = prsDone && (allMerged || (left.every(r => r.approved && !r.changes) && open === 0));
    const out = [
      { id: 'prs', done: prsDone, st: red ? 'fail' : rs.some(r => r.draft) ? 'you' : '', count: n },
      { id: 'feedback', done: fbDone, st: threads || rs.some(r => !r.merged && r.changes) ? 'you' : 'wait', count: threads || '' },
      { id: 'merge', done: allMerged, st: mergeable(rs) ? 'you' : 'wait', count: n && !allMerged ? `${merged} of ${n}` : '' },
    ];
    const first = out.findIndex(x => !x.done);
    // every stage tab has a glyph (W58-8): the stages after the first not done are not yet (open)
    return out.map((x, i) => ({ id: x.id, st: x.done ? 'ok' : (i === first && x.st) || 'open', count: x.count }));
  }
  const stageTip = st => STAGE_TIPS[st] || '';

  // headWord is the pane head's one state word over the PRs read (their facts, null for one not
  // read): {text, tone}, tone the head's (fail, prog, wait, done or '').
  function headWord(facts) {
    const fs = list(facts).filter(Boolean), open = fs.filter(live);
    if (!fs.length) return { text: '', tone: '' };
    if (!open.length) return { text: fs.every(f => f.state.key === 'merged') ? 'All merged' : 'None open', tone: 'done' };
    const n = pred => open.filter(pred).length, on = (word, k) => `${word} on ${k}`;
    const red = n(f => f.ci.key === 'red'), run = n(f => f.ci.key === 'running');
    const changes = n(f => f.review.text === DECISION.CHANGES_REQUESTED.text), required = n(f => f.review.text === DECISION.REVIEW_REQUIRED.text);
    if (red) return { text: on('CI failing', red), tone: 'fail' };
    if (run) return { text: on('CI running', run), tone: 'prog' };
    if (changes) return { text: on('Changes requested', changes), tone: 'wait' };
    if (required) return { text: required === open.length ? 'Not approved yet' : on('Not approved yet', required), tone: '' };
    return open.every(f => f.ci.key === 'green') ? { text: 'All passing', tone: 'done' } : { text: '', tone: '' };
  }

  // threadWords counts a PR's review threads as its open row says them: "2 open of 2".
  function threadWords(pr) {
    const t = (pr && pr.threads) || {}, open = +t.unresolved || 0, all = +t.total || 0;
    return !all ? 'No review threads' : open ? `${open.toLocaleString()} open of ${all.toLocaleString()}` : `${all.toLocaleString()} resolved`;
  }

  // The Feedback tab's filter chips: a thread is open or resolved, a review's summary or a
  // conversation comment is among the reviews.
  const FB_OPEN = 'open', FB_RESOLVED = 'resolved', FB_REVIEWS = 'reviews';
  const fbKind = it => (!it || it.kind !== THREAD ? FB_REVIEWS : it.resolved ? FB_RESOLVED : FB_OPEN);
  const ofPR = (prs, url) => list(prs).filter(p => p && (!url || p.url === url));

  // fbCounts counts the feedback read (of one PR with url) per chip, and forYou: the unresolved
  // comments of others, which the tab's count and the walk cover.
  function fbCounts(prs, url = '') {
    const out = { open: 0, resolved: 0, reviews: 0, forYou: 0 };
    for (const pr of ofPR(prs, url)) for (const it of list(pr.items)) { out[fbKind(it)]++; if (open(it)) out.forYou++; }
    return out;
  }

  // readOf says how much of the PRs' feedback was read: {of, all, partial, text ("1 of 5 PRs read"),
  // action ("Read all 5"), unread}. Feedback read of some PRs is never shown as the whole.
  function readOf(read, all) {
    const every = list(all), got = every.filter(u => list(read).includes(u)), unread = every.filter(u => !got.includes(u));
    const partial = got.length > 0 && unread.length > 0;
    return { of: got.length, all: every.length, partial, unread, text: partial ? `${got.length} of ${every.length} PRs read` : '', action: partial ? `Read all ${every.length}` : '' };
  }
  // WAITS_ON_YOU are the inbox's reasons that say a reviewer's words wait for an answer. unreadWaiting
  // are the PRs not read yet whose inbox row carries one: their feedback is read without asking, so
  // the tab lists every comment an ask counts.
  const WAITS_ON_YOU = ['unanswered', 'new-comment', 'changes-requested'];
  const unreadWaiting = (unread, rowOf) => list(unread).filter(u => { const r = typeof rowOf === 'function' ? rowOf(u) : null; return !!r && list(r.reasons).some(x => x && WAITS_ON_YOU.includes(x.code)); });

  // fbFilter is the chip the tab opens on: the one picked, else Open, else Reviews where no thread
  // is open and some review says something.
  function fbFilter(picked, counts) {
    if ([FB_OPEN, FB_RESOLVED, FB_REVIEWS].includes(picked)) return picked;
    return !counts.open && counts.reviews ? FB_REVIEWS : FB_OPEN;
  }

  // fbList is the Feedback tab's rows under a chip: per PR read (one with url) with something to
  // show, [{url, ref, error, more, items}], its own items alone, in the server's order.
  function fbList(prs, filter, url = '') {
    return ofPR(prs, url).map(pr => ({ url: pr.url, ref: refOf(pr.url), error: str(pr.error), more: !!pr.more, items: list(pr.items).filter(it => fbKind(it) === filter) }))
      .filter(g => g.items.length || g.error);
  }

  // fbGlyph is a comment's state glyph, the one Comments draws the same state with: resolved ok,
  // outdated old, your own none, else open.
  const fbGlyph = it => (it.resolved ? 'ok' : it.outdated ? 'old' : it.mine ? 'none' : 'open');

  // draftBody words a reviewer's comment as a draft for the agent: where it came from, then the
  // comment quoted.
  function draftBody(it, ref) {
    const quoted = str(it && it.body).trim().split('\n').map(l => (l ? `> ${l}` : '>')).join('\n');
    return `PR feedback on ${ref}${it && it.author ? ` from ${it.author}` : ''}:\n\n${quoted}`;
  }

  // mergeActs are the Merge tab's own actions, beside its sentence: Merge N in order while nothing runs
  // and every PR is approved and green, Pause after this PR while a run merges, Resume while it is
  // paused, Retry and Send to the agent once it stopped. [{id, label, tip}], none once all merged.
  // mergeLabel is Merge N in order, N the PRs not merged yet: the one label of the Merge tab's button
  // and the header's primary.
  const mergeLeft = rows => list(rows).filter(r => r && !r.merged).length;
  // mergeConfirm is the question before a merge on GitHub (hotfix r18h): the PRs not merged yet, in
  // merge order, each by repo, number and title, and that it cannot be undone. {title, text, ok}
  function mergeConfirm(rows) {
    const left = list(rows).filter(r => r && !r.merged), n = left.length;
    const line = (r, i) => `${i + 1}. ${String(r.ref || r.url || '').replace('#', ' #')}${r.title ? `, ${r.title}` : ''}`;
    return { title: `Merge ${n} PR${n === 1 ? '' : 's'} on GitHub?`, text: `${left.map(line).join('\n')}\n\nThis can't be undone.`, ok: `Merge ${n}` };
  }
  // pushConfirm is the question before a push of a ticket's commits to its PR branches: each repo
  // with the commits it sends as GET /api/workspace/ahead lists them (its newest five), short sha and
  // subject, then "+N more". {title, text, ok}
  function pushConfirm(rows) {
    const all = list(rows);
    const block = r => {
      const cs = list(r.commits), n = Math.max(+r.ahead || 0, cs.length);
      return [`${str(r.name)} · ${n} commit${n === 1 ? '' : 's'}`, ...cs.map(c => `${str(c.sha)} ${str(c.subject)}`), ...(cs.length && n > cs.length ? [`+${n - cs.length} more`] : [])].join('\n');
    };
    return { title: `Push ${all.map(r => str(r.name)).join(', ')} to GitHub?`, text: `${all.map(block).join('\n\n')}\n\nCI runs again; the reviewers see the new commits.`, ok: 'Push' };
  }
  const mergeLabel = rows => `Merge ${mergeLeft(rows)} in order`;
  // mergeConsequence is that button's tooltip: it names the PRs the press merges, the ones not
  // merged yet, in their order, so it names as many as the label counts.
  const mergeConsequence = rows => `Merges ${list(rows).filter(r => r && !r.merged).map(r => r.ref).filter(Boolean).join(', ') || 'them'} one at a time on GitHub, waiting for each next PR's CI; stops on a failure`;
  // mergeActs are the Merge tab's buttons, the same five in every state, each off with why where it
  // does not apply (W116 #7, w127d): Ready for review, Merge N in order ("Merged" once none is left),
  // the run's Pause or Resume ("Not running" with no run going), Try again and Send to the agent.
  function mergeActs(status, rows, { github = true } = {}) {
    const n = mergeLeft(rows), running = status === 'running', paused = status === 'paused', failed = status === 'failed', underway = running || paused || failed;
    const off = (id, label, tip) => ({ id, label, tip, disabled: true });
    // drafts first, as GitHub merges none, with Ready for review beside it (the PRs pane's Mark ready for all)
    const drafts = github ? list(rows).filter(openDraft) : [];
    const why = !n || status === 'done' ? 'Every PR is merged' : underway ? 'A merge run is under way' : !github ? 'GitHub is off here: merging needs it'
      : drafts.length ? draftsLine(drafts) : !mergeable(rows) ? `Not yet: it ${waitLine(rows)}` : '';
    const ready = drafts.length && !underway ? { id: 'merge-ready', label: 'Ready for review', tip: `Marks ${andList(drafts.map(r => r.ref))} ready for review; GitHub notifies the reviewers` }
      : off('merge-ready', 'Ready for review', underway && drafts.length ? 'A merge run is under way' : 'No drafts to mark ready');
    const merge = { id: 'merge-start', label: n && status !== 'done' ? mergeLabel(rows) : 'Merged', tip: why || "Merges them one at a time on GitHub, waiting for each next PR's CI; stops on a failure", disabled: !!why };
    const run = running ? { id: 'merge-pause', label: 'Pause after this PR', tip: 'The PR merging now finishes; the next one waits until you resume' }
      : paused ? { id: 'merge-resume', label: 'Resume', tip: "Merges the remaining PRs one at a time, waiting for each next PR's CI" }
        : off('merge-pause', 'Not running', 'No merge is running');
    const retry = failed ? { id: 'merge-retry', label: 'Try again', tip: 'Merges again from the PR it stopped at; those already merged stay merged' } : off('merge-retry', 'Try again', 'The merge has not failed');
    const send = failed ? { id: 'merge-send', label: 'Send to the agent', tip: 'Messages the workspace agent with the failure to fix and push' } : off('merge-send', 'Send to the agent', 'No merge failure to send');
    return [ready, merge, run, retry, send];
  }
  // isDraft is a PR's draft flag (shipRow: GitHub's row says so, or the server holds an open one as one)
  const isDraft = r => !!(r && r.draft);
  // openDraft is a draft Ready for review can mark: neither merged nor closed (GitHub refuses those)
  const openDraft = r => isDraft(r) && !r.merged && !(r.state && r.state.key === 'closed');
  // draftsLine is why Merge waits on drafts: "api#41 and web#88 are drafts", "api#41 is a draft"
  const draftsLine = rs => (rs.length === 1 ? `${rs[0].ref} is a draft` : `${andList(rs.map(r => r.ref))} are drafts`);
  // tailSteps are the run's last steps, after its PRs in the same list: the Jira move, then Clean up,
  // each waiting (greyed) until every PR is merged. {id, label, text, state: 'wait' | 'next' | 'done',
  // act (the button's words, '' with none), off (why it is off)}. Clean up stands, off until the last
  // PR merged (w127d).
  function tailSteps({ done = false, key = '', status = '', moved = false, worktrees = 0, sandbox = '' } = {}) {
    const what = [worktrees ? `${worktrees} worktree${worktrees === 1 ? '' : 's'}` : 'the worktrees', sandbox ? `sandbox ${sandbox}` : '', 'the session'].filter(Boolean);
    return [{ id: 'jira', label: 'Jira', text: `${key} → ${status || 'merged'}${done ? '' : ' when the last PR merges'}`, state: !done ? 'wait' : moved ? 'done' : 'next', act: '' },
      { id: 'clean', label: 'Clean up', text: `removes ${what.slice(0, -1).join(', ')} and ${what.slice(-1)[0]}; keeps branches, PRs, Jira and the transcript`, state: done ? 'next' : 'wait', act: 'Clean up…', off: done ? '' : 'Clean up waits until every PR is merged' }];
  }
  // sendAllLabel is the one Send above the Feedback list: how many open comments of others go, or
  // that none does (w127d).
  const sendAllLabel = n => (n > 0 ? `Send ${n} to agent…` : 'Nothing to send');

  // agentNote is what Send to agent… types to the ticket's session for one thread with the user's own
  // note (their answer to the reviewer, or what to do about it): where the comment is, who wrote
  // it, its first words, then the note. it carries ref (repo#n) beside the item's own fields.
  function agentNote(it, note) {
    const i = it || {}, file = str(i.rel || i.path), where = [str(i.ref), file ? `${file}${+i.line > 0 ? ':' + i.line : ''}` : ''].filter(Boolean).join(' ');
    return `PR feedback${where ? ' on ' + where : ''} from ${str(i.author) || 'a reviewer'}: "${excerpt(i.body, 300)}"\nMy note: ${str(note).trim()}\n`
      + 'Address it in code and verify locally. Do not reply on GitHub or push: I review and push.';
  }
  // noteSend says which way a thread's Send to agent… goes: 'message' with a note (typed to the
  // session with the thread, agentNote), 'round' without one (a review round of its own, as before).
  const noteSend = note => (str(note).trim() ? 'message' : 'round');

  // FOLLOWUPS_ASK is what Ask for follow-ups writes in the agent's composer for the user to send.
  const FOLLOWUPS_ASK = 'File follow-up tickets from the review findings we declined, and list them here.';
  // noted keeps when each thread was sent with a note ({id: at}, the newest NOTED_MAX of them);
  // notedAt reads one; notedLine is what the thread then says.
  const NOTED_MAX = 200;
  const noted = (map, id, at) => Object.fromEntries(Object.entries({ ...(map && typeof map === 'object' ? map : {}), [id]: +at }).sort((a, b) => b[1] - a[1]).slice(0, NOTED_MAX));
  const notedAt = (map, id) => (map && typeof map === 'object' && +map[id] > 0 ? +map[id] : 0);
  const notedLine = when => `sent with a note${when ? ` · ${when}` : ''}`;

  // draftOf is the draft comment Send to agent leaves in Comments for a thread (POST
  // /api/reviews/comments's fields: lines counted from 1): on its lines of its file in the
  // workspace. null for what has no line there: a review's summary, a conversation comment, a thread
  // on a file the workspace lacks or on a whole file.
  function draftOf(it, ref) {
    if (!it || it.kind !== THREAD || it.missing || !it.rel || !(+it.line > 0)) return null;
    const end = +it.line, start = +it.startLine > 0 && +it.startLine <= end ? +it.startLine : end;
    return { file: str(it.rel), side: it.side === SIDE_OLD ? 'old' : 'new', start, end, body: draftBody(it, ref) };
  }

  // checkRows are the Checks tab's rows: the failing checks of the PRs read, [{id, url, ref, name,
  // run}], run the web page of its run ('' with none). The server names the failing checks alone.
  function checkRows(rows) {
    return list(rows).flatMap(r => (r && r.f && live(r.f) ? r.f.ci.failing.map(c => ({ id: `${r.url} ${c.name}`, url: r.url, ref: refOf(r.url), name: c.name, run: c.url })) : []));
  }

  // mergedLine is the Merged fold's summary: how many, then their repos ("7 · api, web, lib …"), never
  // one PR's title (they often share it).
  function mergedLine(rows, max = 4) {
    const rs = list(rows), repos = [...new Set(rs.map(r => refOf(r.url).replace(/#\d+$/, '')).filter(Boolean))];
    return rs.length ? `${rs.length} · ${repos.slice(0, max).join(', ')}${repos.length > max ? ' …' : ''}` : '';
  }

  // sharedTitle is the title every PR of a list carries (two or more, compared without case and outer
  // space), '' when they differ: it is then said once, in the list's head, and each row leads with
  // its repo#n.
  function sharedTitle(titles) {
    const ts = list(titles).map(t => str(t).trim());
    return ts.length > 1 && ts[0] && ts.every(t => t.toLowerCase() === ts[0].toLowerCase()) ? ts[0] : '';
  }

  // mergeState is where the merge stands, from the PRs' own states (rows: shipRow): done once every
  // one is merged, part with some merged, ready when all that remain can merge (waitsOn), else
  // wait; lead says it: "All 2 merged", "7 of 8 merged · web#88 is left", "all 2 approved · CI green
  // · Merge 2 in order is yours to press". Nothing here speaks of a merge to come once it is done.
  function mergeState(rows) {
    const rs = list(rows), n = rs.length, merged = rs.filter(r => r.merged), left = rs.filter(r => !r.merged);
    if (!n) return { key: 'wait', merged: 0, total: 0, lead: 'No pull requests to merge yet' };
    if (!left.length) return { key: 'done', merged: n, total: n, lead: n === 1 ? 'Merged' : `All ${n} merged` };
    const ready = mergeable(rs), rest = left.length === 1 ? `${left[0].ref} is left` : `${left.length} left`;
    const ci = left.every(r => r.ci.key === 'none') ? 'no checks' : left.some(r => r.ci.key === 'none') ? 'CI green where there is any' : 'CI green';
    const why = left.length === 1 && !ready ? waitsOn(left[0]) : waitLine(left);
    if (merged.length) return { key: ready ? 'ready' : 'part', merged: merged.length, total: n, lead: `${merged.length} of ${n} merged · ${rest}${ready ? ` · approved, ${ci}: Merge in order is yours to press` : `: ${why}`}` };
    return ready ? { key: 'ready', merged: 0, total: n, lead: `all ${n} approved · ${ci} · Merge ${n} in order is yours to press` }
      : { key: 'wait', merged: 0, total: n, lead: `Merge in order ${waitLine(left)}` };
  }

  // botReports splits a PR's feedback rows for the list: the open machine reports that ask nothing
  // (triage fyi) fold into one line, "7 bot reports, no action", or one into its own headline,
  // "Database no change · bot report, no action"; the rest stay rows.
  // peopleFirst puts a review that asks for changes first, the rest in their order.
  const asksChanges = it => !!it && it.kind === REVIEW && str(it.state).toUpperCase() === CHANGES_REQUESTED;
  const peopleFirst = items => [...list(items)].sort((a, b) => (asksChanges(b) ? 1 : 0) - (asksChanges(a) ? 1 : 0));
  const noAction = (it, overrides = {}) => machine(it) && !it.mine && !it.resolved && triageOf(it, overrides) === 'fyi';
  function botReports(items, overrides = {}) {
    const bots = [], rest = [];
    for (const it of list(items)) (noAction(it, overrides) ? bots : rest).push(it);
    const one = bots.length === 1 ? headline(bots[0].body) : '';
    // head and tail are the line's two parts: a one-report line's headline gives way, its tail stays
    const head = !bots.length ? '' : one || `${bots.length} bot report${bots.length === 1 ? '' : 's'}, no action`, tail = one ? '· bot report, no action' : '';
    return { bots, rest: peopleFirst(rest), line: tail ? `${head} ${tail}` : head, head, tail };
  }

  // summaryLine is the pane's collapsed line (pa-scale): "2 PRs · CI 3/4", the PRs whose checks pass
  // over those that have checks; "2 PRs" alone before their details are read or with no checks.
  function summaryLine(n, facts) {
    const count = +n || 0, withCI = list(facts).filter(f => f && f.ci && f.ci.key !== 'none'), green = withCI.filter(f => f.ci.key === 'green').length;
    if (!count) return '';
    return `${count} PR${count === 1 ? '' : 's'}${withCI.length ? ` · CI ${green}/${withCI.length}` : ''}`;
  }

  // stripTip is the strip button's tooltip: "PRs: 2", then what the summary line adds to the count
  // ("PRs: 2 · CI 1/2"), never the count said twice (Z6-31).
  function stripTip(title, line) {
    const rest = str(line).replace(/^\d+ PRs?(?: · )?/, '');
    return rest ? `${title} · ${rest}` : str(title);
  }

  return { fbShared,
    FOLLOWUPS_ASK,
    summaryLine, stripTip, glanceOf, glanceTip, GLANCE, ciGlyph, rowWord, rowState, openThreads, stages, stageTip, headWord, threadWords, FB_OPEN, FB_RESOLVED, FB_REVIEWS, fbKind, fbCounts, fbFilter, fbList, fbGlyph, draftBody, draftOf, checkRows, mergedLine, sharedTitle, mergeState, botReports, peopleFirst, BOT_FAIL, emojiText, isOpen: open,
    THREAD, REVIEW, COMMENT, LAYER, MARK, ANCHOR_REACH, toolOf, groupsOf, chunks, mergeFeedback, refOf, prFacts, reviewOf, decisionWord, ciOf, mergeOf, threadsOf, feedbackGroups, feedbackCount,
    waitsOn, waitLine, mergeChip, serverHeld, readOf, unreadWaiting, prose, tableHead, agentNote, noteSend, mergeLabel, mergeConsequence, noted, notedAt, notedLine, mergeActs, tailSteps, sendAllLabel, excerpt, placeOf, chipsOf, walkList, fileThreads, walkStep, walkText, anchorOf, lineOf, markersOf, sentRounds, sendPlan, pickAll, togglePicks, sendText, sendOutcome, budgetText, webURL,
    announcePRs, announceText, announcementButton, announcementToast, nameOf, readyOf, readyText, readyOutcome,
    THREAD_REPLY, THREAD_RESOLVE, THREAD_UNRESOLVE, threadActs, threadBody, threadRoute, threadOutcome, sendKey,
    CI_MARK, roundsSent, mergeRank, mergeOrder, mergeConfirm, pushConfirm, chainOf, shipRow, ledgerRow, readyBatch, readyBatchText, readyAllHold, mergeable, TRIAGE, triageOf, triaged,
    runStatus, newlyMerged, runRow, runSummary, cycleOf,
  };
})();

if (typeof module !== 'undefined') module.exports = prsutil;
