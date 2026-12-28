'use strict';
// reviewstageutil.js: pure helpers of the reviewer's stages (reviewflow.js): where a review space,
// or a review asked of you with no space yet, stands among Request · First pass · Your pass ·
// Publish · Re-review · Approve, what comes next and who does it, and its status line; the request
// items the review board's cards make; the request page's words. No DOM, so the node tests load it;
// the browser sees it as the global reviewstageutil.

const reviewstageutil = (() => {
  const list = v => (Array.isArray(v) ? v : []);
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  const pending = c => !!c && !c.round && !c.out && (c.status === 'draft' || c.status === 'outdated');
  const normURL = u => String(u || '').replace(/\/+$/, '').toLowerCase();

  // prsOf joins a space's PRs (its mark's) with what the board read of them (prs: {url, state,
  // myReview, pushedSinceMyReview, reRequested, ci}); a PR the board has not read is open.
  function prsOf(mark, prs) {
    const read = new Map(list(prs).map(p => [normURL(p && p.url), p]));
    return list(mark && mark.prs).map(p => ({ ...p, ...(read.get(normURL(p && p.url)) || {}) }));
  }

  const approvedByMe = p => p.myReview === 'APPROVED';
  const sameOid = (a, b) => { const x = String(a || '').toLowerCase(), y = String(b || '').toLowerCase(); return !!x && !!y && (x.startsWith(y) || y.startsWith(x)); };
  // pushedSince says a head the watcher read (push, at checked) is a push since your review of pr,
  // not just one the space's worktree lacks: never the commit your review was of (myReviewHead), and
  // never a head read before the review was submitted. A PR you have not reviewed is behind by any
  // head the space does not hold (held).
  function pushedSince(pr, push, held, checked) {
    if (!push || sameOid(push, held)) return false;
    const p = pr || {};
    if (!p.myReview) return true;
    if (p.myReviewHead) return !sameOid(push, p.myReviewHead);
    const at = Date.parse(String(p.myReviewAt || '')), read = Date.parse(String(checked || ''));
    return !(Number.isFinite(at) && Number.isFinite(read) && at >= read);
  }
  // isGone reads GitHub's facts however they arrive: the mark's state as gh wrote it (MERGED), the
  // board's merged or closed date and its section, the watcher's lower-case state. A stale OPEN in
  // the mark never outweighs a merge the board read.
  const isGone = p => !!p && (/^(merged|closed)$/i.test(String(p.state || '')) || !!p.merged || !!p.closed || p.section === 'merged');
  const reviewedByMe = p => !!p && !!p.myReview;
  const ref = p => `${String(p.repo || '').split('/').pop()}#${p.number}`;

  // reviewStageOf is a review space's stage: mark its AskspaceMark (null for a request with no space
  // yet), review its comments' state (GET /api/reviews), session the reviewer agent ({working}, or
  // null), prs what the board read of its PRs, watch the watcher's state of the space ({paused}). It
  // answers {cur, next: {actor, text}, status}.
  function reviewStageOf(mark, review, session, prs, watch) {
    const all = prsOf(mark, prs), n = all.length || list(mark && mark.prs).length;
    const comments = list(review && review.comments), drafts = comments.filter(pending), posted = comments.filter(c => c && c.github);
    const failing = all.filter(p => p.ci === 'fail').map(ref);
    const ci = failing.length ? ` · ${failing.join(', ')} CI failing` : '';
    const author = all.map(p => p.author).find(Boolean) || 'The author';
    // a push the space does not hold yet, while you still draft: said, with Update to latest (never automatic)
    const behind = all.filter(p => !isGone(p) && p.pushedSinceMyReview && !p.myReview).map(ref);
    const pushed = behind.length ? ` · ${author} pushed ${behind.join(', ')}: update to latest` : '';
    const kept = notPublished(comments).length, left = kept ? ` · ${kept} not published` : '';
    if (!mark) return { cur: 'request', next: { actor: 'you', text: 'You: start review' }, status: 'Not started' };
    // GitHub's facts come first: PRs all merged or closed leave nothing to start, walk or publish,
    // whoever posted the review and whatever drafts were left behind.
    if (all.length && all.every(isGone)) {
      const never = drafts.length && !kept ? ` · ${plural(drafts.length, 'draft')} never published` : '';
      return { cur: 'approve', next: { actor: 'you', text: 'You: clean up' }, status: `All ${plural(n, 'PR')} merged or closed${left}${never}` };
    }
    // a review of yours GitHub holds is a published one, posted from here or not
    const reviewed = posted.length > 0 || all.some(reviewedByMe);
    // the reviewer at work is the first pass only until comments are posted: a review never goes back
    if (session && session.working && !reviewed) {
      return { cur: 'first', next: { actor: 'agent', text: `Agent: reviewing ${plural(n, 'PR')}` }, status: `First pass · ${plural(drafts.length, 'draft')} so far${ci}${pushed}` };
    }
    // the space's drafts are not read yet: say so instead of guessing a stage from nothing
    if (!review) return { cur: session ? 'yours' : 'request', next: { actor: 'none', text: 'Reading the review…' }, status: 'Reading the review…', loading: true };
    const outdated = drafts.filter(c => c.status === 'outdated');
    if (outdated.length) {
      const prOf = c => all.find(p => p.dir && String(c.file || '').startsWith(p.dir + '/')), refs = [...new Set(outdated.map(prOf).filter(Boolean).map(ref))];
      return { cur: reviewed ? 'rereview' : 'yours', next: { actor: 'you', text: `You: move ${plural(outdated.length, 'draft')} to the new code` },
        status: `${author} pushed ${refs.join(', ') || 'a PR'} while you drafted · ${plural(outdated.length, 'draft')} outdated${ci}` };
    }
    if (drafts.length) {
      const stage = reviewed ? 'rereview' : 'yours';
      return { cur: stage, next: { actor: 'you', text: `You: review ${plural(drafts.length, 'draft')}, then submit` }, status: `${plural(drafts.length, 'draft')} ready to walk${ci}${pushed}` };
    }
    if (!reviewed) {
      // a space whose mark names no reviewer (an older one) still began if comments were ever left in it
      const begun = session || (comments.length ? { self: false } : null);
      return begun ? { cur: 'yours', next: { actor: 'you', text: 'You: walk the PRs' }, status: `${begun.self ? 'Your pass · no agent' : 'First pass done · no drafts'}${ci}${pushed}` }
        : { cur: 'request', next: { actor: 'you', text: 'You: start review' }, status: 'Not started' };
    }
    const open = all.filter(p => !isGone(p)), approved = all.filter(approvedByMe);
    const moved = open.filter(p => p.myReview && (p.pushedSinceMyReview || p.reRequested));
    if (moved.length) return { cur: 'rereview', next: { actor: 'you', text: `You: re-review ${moved.map(ref).join(', ')}` }, status: `${plural(moved.length, 'PR')} changed since your review${ci}` };
    if (approved.length) {
      const awaiting = open.filter(p => !approvedByMe(p)), paused = !!(watch && watch.paused);
      const watching = paused ? 'watching paused' : `watching ${plural(open.length, 'PR')}`;
      // your approval of every PR still open is the review's end state (approved): nothing waits on you
      return { cur: 'approve', approved: !awaiting.length, next: paused ? { actor: 'you', text: 'You: resume watching' } : { actor: 'others', text: `Waiting: ${watching} until ${open.length === 1 ? 'it merges' : 'they merge'}` },
        status: `Approved ${approved.length} of ${n}${awaiting.length ? `; awaiting further review: ${awaiting.map(ref).join(', ')}` : ''}; ${watching}` };
    }
    const said = posted.length ? `Published ${plural(posted.length, 'comment')} on ${plural(n, 'PR')}` : `Reviewed ${plural(all.filter(reviewedByMe).length, 'PR')} on GitHub`;
    return { cur: 'publish', next: { actor: 'others', text: 'Waiting: author answers your review' }, status: `${said}${left}` };
  }

  // reviewerWorking says the space's reviewer agent is at work: the session its mark names, among
  // the dashboard's sessions. A shell you run in the space, or any other session, is not the review.
  const sessionName = s => (s && ((s.tmux && s.tmux.session) || s.name)) || '';
  // A mark older than its reviewer field names none: the reviewer is then the session named after
  // the space's folder with a number (review-proj-12-1), never a shell (review-proj-12-sh-1).
  function isReviewer(mark, name) {
    const named = String((mark && mark.reviewer) || ''), folder = String((mark && mark.path) || '').replace(/\/+$/, '').split('/').pop();
    if (named) return name === named;
    return !!folder && name.startsWith(folder + '-') && /^\d+$/.test(name.slice(folder.length + 1));
  }
  function reviewerWorking(mark, sessions) {
    return list(sessions).some(s => isReviewer(mark, sessionName(s)) && (s.state === 'working' || s.state === 'starting'));
  }

  // recheckOf tells where a re-check you started ({name, at}: its session, when) stands at now: it runs
  // while its session works, and for its first RECHECK_GRACE ms whatever the dashboard says of it
  // (not listed yet, or idle while claude starts); after that, a session not at work has ended it.
  const RECHECK_GRACE = 20000;
  function recheckOf(run, sessions, now) {
    if (!run) return { running: false, ended: false };
    const at = list(sessions).some(s => sessionName(s) === run.name && (s.state === 'working' || s.state === 'starting'));
    const running = at || now - run.at < RECHECK_GRACE;
    return { running, ended: !running };
  }

  // recheckLine is the re-review page's line while the agent re-checks n answers.
  const recheckLine = n => `The agent is re-checking ${n ? plural(n, 'answer') : 'the answers'}…`;
  // recheckNext is a published review's next step while its reviewer is at work: the re-check of the
  // author's answers, the agent's turn (the stage stays where it is: a review never goes back)
  const recheckNext = author => ({ actor: 'agent', text: `Agent: re-checking ${author ? `${author}'s` : 'the'} answers` });

  // pushesOf are the pushes the space does not hold yet, {url, head, now}: what the watcher read
  // (watch.pushed) and GitHub's heads as the re-review read them (view.prs[].now).
  const sameHead = (a, b) => { const x = String(a || '').toLowerCase(), y = String(b || '').toLowerCase(); return !!x && !!y && (x.startsWith(y) || y.startsWith(x)); };
  function pushesOf(mark, watch, view) {
    const now = new Map(list(view && view.prs).filter(p => p && p.now && !p.error).map(p => [normURL(p.url), String(p.now)]));
    const watched = new Set();
    for (const [url, head] of Object.entries((watch && watch.pushed) || {})) { now.set(normURL(url), String(head)); watched.add(normURL(url)); }
    return list(mark && mark.prs).filter(p => now.has(normURL(p.url)) && (p.head || watched.has(normURL(p.url))) && !sameHead(now.get(normURL(p.url)), p.head))
      .map(p => ({ url: p.url, head: p.head || '', now: now.get(normURL(p.url)) }));
  }
  // behindText says why an approval did not go: the PRs moved past what the space shows.
  const behindText = pushes => `${list(pushes).map(p => prRef(p.url)).join(', ')} moved since this space read ${list(pushes).length === 1 ? 'it' : 'them'}: update to the latest and look before you approve`;

  // freshAnswer says the review board's answer was fetched within maxAge of now: one older is read again.
  const freshAnswer = (answer, now, maxAge) => !!answer && !answer.error && !!answer.fetched && now - Date.parse(answer.fetched) < maxAge;

  // notPublished are the drafts you left out of a publish: kept, never pending, yours to include later.
  const notPublished = comments => (list(comments).some(c => c && c.github) ? list(comments).filter(c => c && c.out && !c.round && !c.github && (c.status === 'draft' || c.status === 'outdated')) : []);

  // keptLabel and keptConsequence word the offer to publish the drafts left out of a publish.
  const keptLabel = n => `Submit ${n} left out…`;
  const keptConsequence = n => `Puts the ${plural(n, 'draft')} you left out back in and opens Submit to GitHub; nothing posts until you click Submit to GitHub`;

  // selfSteps are a review's steps with no agent: there is no first pass to wait for.
  const selfSteps = stage => ({ ...stage, steps: list(stage && stage.steps).filter(s => s.id !== 'first') });

  // requestAsk is the ask of a review asked of you with no space yet, as Needs you lists it.
  function requestAsk(card) {
    const prs = list(card && card.prs).filter(p => p.state !== 'merged'), author = (card && card.authors && card.authors[0]) || 'A teammate';
    const name = (card && card.key) || ref(prs[0] || {});
    return { id: `review-request:${card.id}`, workspace: requestPath(card), key: (card && card.key) || '', kind: 'review', title: `Start the review of ${name}`,
      detail: `${author} asked for your review of ${plural(prs.length, 'PR')}: ${prs.map(ref).join(', ')}`, askedBy: author, since: (card && card.created) || '', ref: (prs[0] && prs[0].url) || '',
      context: `review request · ${plural(prs.length, 'PR')}`, options: [], questions: [], explainer: '', state: 'open', session: '', delivery: 'message' };
  }

  // pushedText says what the author pushed and when: "jo pushed api#308 (2315fff → 9a41c07) while you
  // draft", or "since your review" in a re-review with no drafts.
  function pushedText(author, pushes, when = 'while you draft') {
    const short = s => String(s || '').slice(0, 7);
    const parts = list(pushes).map(p => `${prRef(p.url)}${p.head && p.now ? ` (${short(p.head)} → ${short(p.now)})` : ''}`);
    return parts.length ? `${author || 'The author'} pushed ${parts.join(', ')} ${when}` : '';
  }

  // cleanupBlock words a clean up that did not go: what blocks it and what unblocks it. A terminal
  // waiting for you is never ended by Force (Force is for changes left in the worktrees).
  const AT_WORK = /^(?:(?:claude|codex) in )?(\S+) (?:is (?:waiting for you|busy|starting|running\b)|has recent output)/;
  function cleanupBlock(reason, { forceable = false, atWork = false } = {}) {
    const why = String(reason || '').trim();
    if (!why) return null;
    const session = (why.match(AT_WORK) || [])[1] || '';
    if (session || atWork) return { session, text: `${why.replace(/[.\s]+$/, '')}. Answer or stop it in its terminal, then clean up again.`, force: false, forceNote: 'Force does not end a terminal at work: it only removes worktrees with changes left in them.' };
    return { session: '', text: why, force: !!forceable, forceNote: forceable ? '' : 'Force would not change this.' };
  }

  // firstLayout is how a review space lays out the first time it opens, by its stage: 'first' the
  // reviewer's terminal over Changes, 'walk' Changes + diff + Comments, 'request' (not started yet)
  // Changes + the first changed file with the PRs beside, 'page' the PRs pane maximized (the
  // published review, the approved or merged page). Never the Agent chat.
  const firstLayout = stage => (stage === 'first' ? 'first' : stage === 'yours' || stage === 'rereview' ? 'walk' : stage === 'request' ? 'request' : 'page');

  // loadingStage stands in for a review space whose comments are still to be read: its stage is
  // not known yet, which is not the same as not started.
  const loadingStage = working => ({ cur: working ? 'first' : 'request', next: working ? { actor: 'agent', text: 'Agent: reviewing' } : { actor: 'none', text: 'Reading the review…' }, status: 'Reading the review…' });

  // requestCards are the board's cards (reviewboardutil.boardOf lanes) asking your review that no
  // space holds yet.
  const requestCards = lanes => list(lanes).flatMap(l => list(l.cards)).filter(c => c && !c.space && c.lane === 'toreview' && list(c.prs).some(p => p.requested && !p.gone));

  const requestPath = card => `review-request:${card.id}`;

  // requestItem is the inventory item of a card asking your review (D17).
  function requestItem(card) {
    const prs = list(card.prs).filter(p => p.state !== 'merged');
    const author = card.authors && card.authors[0] ? card.authors[0] : '';
    return {
      path: requestPath(card), kind: 'review-request', key: card.key || '', name: card.key || ref(prs[0] || {}),
      title: card.summary || (prs[0] && prs[0].title) || '', author, state: 'you', status: 'Not started',
      next: { actor: 'you', text: 'You: start review' }, since: card.created || '', card,
    };
  }

  // requestHead is the request page's title: "<author> asked for your review · N PRs".
  const requestHead = (card, author) => `${author || 'A teammate'} asked for your review · ${plural(list(card && card.prs).filter(p => p.state !== 'merged').length, 'PR')}`;

  // requestFrom says where the request came from: GitHub, and the Slack message its PRs were pasted from.
  const requestFrom = card => [card && card.key, `from GitHub${card && card.slack ? ' and Slack' : ''}`].filter(Boolean).join(' · ');

  // startConsequence says what Start review makes.
  function startConsequence(card) {
    const prs = list(card && card.prs).filter(p => p.state !== 'merged');
    const trees = prs.map(p => `${String(p.repo || '').split('/').pop()}-${p.number}`).sort();
    const name = `review-${String((card && card.key) || 'prs').toLowerCase()}`;
    return `Start creates ${name} with a worktree per PR${trees.length ? ` (${trees.join(', ')})` : ''} and a review agent.`;
  }

  // ---- publish (FR04), outdated drafts (FX02), re-review (FR05), approve (FR06)

  const firstLine = c => String((c && c.body) || '').split('\n')[0];
  // kindOf is a draft's kind for the publish counts: its severity, else its words' prefix.
  function kindOf(c) {
    if (c && ['blocking', 'point', 'question', 'nit'].includes(c.severity)) return c.severity;
    const w = firstLine(c);
    if (/^\s*q:/i.test(w) || /\?\s*$/.test(w)) return 'question';
    if (/^\s*nit:/i.test(w)) return 'nit';
    if (/blocking/i.test(w)) return 'blocking';
    return 'point';
  }
  const KIND_WORDS = { blocking: ['blocking', 'blocking'], point: ['point', 'points'], question: ['question', 'questions'], nit: ['nit', 'nits'] };
  // kindText counts drafts by kind: "1 blocking · 2 points".
  function kindText(drafts) {
    const n = { blocking: 0, point: 0, question: 0, nit: 0 };
    for (const c of list(drafts)) n[kindOf(c)]++;
    const parts = Object.keys(n).filter(k => n[k]).map(k => `${n[k]} ${KIND_WORDS[k][n[k] === 1 ? 0 : 1]}`);
    return parts.join(' · ') || 'no comments';
  }

  const publishLabel = (comments, prs) => `Publish ${plural(comments, 'comment')} on ${plural(prs, 'PR')} · posts to GitHub`;
  const publishSub = (login, comments, prs) => [login ? `as ${login}` : '', `${plural(comments, 'comment')} on ${plural(prs, 'PR')}`].filter(Boolean).join(' · ');

  // previewOf is exactly what a PR's review posts: its event, its comments inline ({file, line,
  // body}) and its body with the drafts outside the diff folded in, as the server folds them
  // (reviewgithub.go foldedBody). drafts are those picked; folded the ids GitHub's diff lacks.
  function previewOf(drafts, folded, event, body) {
    const folds = new Set(list(folded)), inline = [], out = [];
    for (const c of list(drafts)) (folds.has(c.id) ? out : inline).push(c);
    const where = c => `${String(c.file || '').split('/').slice(1).join('/')}:${c.start}${c.end > c.start ? '-' + c.end : ''}`;
    let text = String(body || '');
    if (out.length) {
      const parts = text ? [text, ''] : [];
      parts.push("**On lines outside this pull request's diff:**", '');
      for (const c of out) {
        parts.push('- `' + where(c) + '`' + (c.side === 'old' ? ' (before the change)' : ''), '');
        for (const line of String(c.body || '').replace(/\r\n?/g, '\n').split('\n')) parts.push(('  > ' + line).replace(/ +$/, ''));
        parts.push('');
      }
      text = parts.join('\n').replace(/\n+$/, '');
    }
    return { event, inline: inline.map(c => ({ id: c.id, file: where(c), body: String(c.body || '') })), folded: out.length, body: text };
  }

  // ---- Covers (w127a): the Submit dialog's right pane, every draft by PR then file

  // coverWords are a draft's first words as Covers lists them: its first line, a kind's prefix
  // ("Blocking:", "nit:", "Q:") left out, as its kind stands beside them, its first letter up.
  const coverWords = c => firstLine(c).replace(/^\s*(?:blocking|nit|q|question|point)\s*:\s*/i, '').replace(/^./, x => x.toUpperCase());
  // coverOrder sorts a PR's drafts as GitHub lists a review's comments: by file, the new side before
  // the old, then by line (reviewutil.githubGroups's order, the outdated ones among them).
  const coverOrder = (a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0) || (a.side === b.side ? 0 : a.side === 'new' ? -1 : 1) || a.start - b.start;
  // coverFiles lists a PR's drafts by file, in coverOrder: [{path, dir, name, drafts}], path the
  // file's in its repo (its PR's folder left out), dir its folders ('' at the top) and name the rest.
  function coverFiles(drafts) {
    const out = [];
    for (const c of [...list(drafts)].sort(coverOrder)) {
      const path = String(c.file || '').split('/').slice(1).join('/');
      let f = out[out.length - 1];
      if (!f || f.path !== path) {
        const cut = path.lastIndexOf('/');
        f = { path, dir: cut < 0 ? '' : path.slice(0, cut), name: path.slice(cut + 1), drafts: [] };
        out.push(f);
      }
      f.drafts.push(c);
    }
    return out;
  }
  // coversCount is Covers' count: what goes in how many files, or how many of all the drafts go.
  const coversCount = (going, all, files) => (going === all ? `${plural(going, 'comment')} in ${plural(files, 'file')}` : `${going} of ${plural(all, 'draft')} go · ${plural(files, 'file')}`);

  // outdatedPicked are the drafts a push left without their lines that are still in: they keep a
  // publish from going until each is moved or dropped.
  const outdatedPicked = comments => list(comments).filter(c => c && c.status === 'outdated' && !c.round && !c.out && !c.github);
  const moveLabel = n => `Move ${plural(n, 'draft')}`;
  const moveConsequence = n => `Moves ${plural(n, 'outdated draft')} to the suggested lines on the new code; nothing posts`;
  const outdatedNote = (was, head) => `your draft was on the old line ${was}${head ? ` · force-push ${String(head).slice(0, 7)}` : ''}`;

  // threadState is a published comment's state on re-review: {text, tone}, tone ok for one you
  // checked, agent for the agent's verdict alone, '' for the author's word alone, you while open.
  function threadState(t) {
    const x = t || {};
    if (x.myCheck) return { text: x.resolved ? 'resolved · you checked' : 'you checked', tone: 'ok' };
    if (x.agentCheck) return { text: `agent: ${x.agentCheck}${x.resolved ? ' · resolved' : ''}`, tone: 'agent' };
    if (x.resolved) return { text: 'resolved by author', tone: '' };
    if (list(x.replies).length) return { text: 'answered', tone: '' };
    return { text: x.folded ? 'in the summary · open' : 'open', tone: 'you' };
  }
  const threadDone = t => !!t && (t.myCheck || (t.resolved && t.agentCheck !== 'not-fixed'));

  // approveTargets are the PRs ready to approve: open, not approved yet, and every published comment
  // on them resolved or checked. refs by url names them.
  function approveTargets(view) {
    const v = view || {}, threads = list(v.threads);
    return list(v.prs).filter(p => p && !p.approved && !p.error && (p.state || 'open') === 'open'
      && threads.filter(t => normURL(t.pr) === normURL(p.url)).every(threadDone));
  }
  const prRef = url => { const m = String(url || '').match(/\/([^/]+)\/pull\/(\d+)/); return m ? `${m[1]}#${m[2]}` : String(url || ''); };
  const approveLabel = prs => `Approve ${list(prs).map(p => prRef(p.url).split('#')[0]).join(' + ')} on GitHub · posts an approval`;
  // approveConfirm is the question before approvals post on GitHub: the PRs, each by repo, number and
  // title, and that their authors are notified. {title, text, ok}
  function approveConfirm(prs) {
    const all = list(prs), n = all.length, line = (p, i) => `${i + 1}. ${prRef(p.url).replace('#', ' #')}${p.title ? `, ${p.title}` : ''}`;
    return { title: `Approve ${n} PR${n === 1 ? '' : 's'} on GitHub?`, text: `${all.map(line).join('\n')}\n\nPosts an approval as you; ${n === 1 ? 'its author is' : 'their authors are'} notified.`, ok: `Approve ${n}` };
  }
  const approveConsequence = prs => `Posts an approval as you on ${list(prs).map(p => prRef(p.url)).join(', ')}; the authors are notified`;

  // unreadPRs are the links of the spaces' PRs the board's answer does not hold and the mark does not
  // know as gone: a PR merged before the board's window, whose state has to be asked for.
  function unreadPRs(marks, read) {
    const known = new Set(list(read).map(p => normURL(p && p.url)));
    return [...new Set(list(marks).filter(m => m && m.kind === 'review').flatMap(m => list(m.prs)).filter(p => p && p.url && !isGone(p) && !known.has(normURL(p.url))).map(p => p.url))].sort();
  }

  // approvedRows are the approve page's rows (FR06): each PR with its CI and your last review.
  function approvedRows(mark, prs) {
    return prsOf(mark, prs).map(p => ({ url: p.url, ref: ref(p), title: p.title || '', ci: p.ci || '', review: p.myReview === 'APPROVED' ? 'Approved' : p.myReview ? 'Commented' : 'Not reviewed', gone: isGone(p) }));
  }
  const allOf = n => (n === 2 ? 'both' : `all ${n}`);
  const watchText = (rows, author) => {
    const open = list(rows).filter(r => !r.gone && r.review !== 'Approved'), red = list(rows).filter(r => !r.gone && r.ci === 'fail');
    if (list(rows).length && list(rows).every(r => r.gone)) return `Nothing: ${allOf(list(rows).length) === 'both' ? 'both PRs are' : list(rows).length === 1 ? 'the PR is' : 'every PR is'} merged or closed.`;
    if (!open.length && red.length) return `${red.map(r => r.ref).join(' and ')}: CI is red, so ${red.length === 1 ? 'it' : 'they'} cannot merge yet. Workbench watches until ${red.length === 1 && list(rows).length === 1 ? 'it merges' : 'they merge'}.`;
    return open.length ? `${open.map(r => r.ref + (r.ci === 'fail' ? ' (CI red)' : '')).join(' and ')}. Workbench watches ${allOf(list(rows).length)} until they merge.` : `Nothing waits on ${author || 'the author'}. Workbench watches the PRs until they merge.`;
  };
  const cleanedText = (n, kept) => `${n === 1 ? 'The PR is' : `${allOf(n) === 'both' ? 'Both' : 'All ' + n} PRs are`} merged or closed. Clean up removes the ${plural(n, 'worktree')} and the review agent; your comments stay on GitHub${kept ? `, and ${plural(kept, 'draft')} you did not publish ${kept === 1 ? 'goes' : 'go'} with the space` : ''}.`;
  // cleanText says what happens once the PRs merge: the watcher cleans up alone only when it is set to
  // approvedCleanText is the approved page's Clean up box once you approved every PR still open.
  const approvedCleanText = (n, alone = true) => `You approved ${n === 1 ? 'it' : 'every PR still open'}: Clean up is in the header now. It removes the ${plural(n, 'worktree')} and the review agent; your comments stay on GitHub. `
    + `A push or a new request for your review reopens it${alone ? '; left alone, Workbench cleans up after the merge' : ''}.`;
  const cleanText = (n, alone = true) => `When ${n === 1 ? 'it merges' : `${allOf(n)} merge`}, ${alone ? 'Workbench removes' : 'Clean up shows in the header: it removes'} the ${plural(n, 'worktree')} and the review agent; your comments stay on GitHub.`;

  return { prsOf, pushedSince, reviewStageOf, reviewerWorking, recheckOf, recheckLine, recheckNext, RECHECK_GRACE, pushesOf, behindText, freshAnswer, loadingStage, requestCards, requestPath, requestItem, requestHead, requestFrom, startConsequence,
    kindOf, kindText, publishLabel, publishSub, previewOf, coverWords, coverFiles, coversCount, outdatedPicked, moveLabel, moveConsequence, outdatedNote,
    threadState, threadDone, approveTargets, prRef, approveLabel, approveConfirm, approveConsequence, approvedRows, watchText, cleanText, approvedCleanText, cleanedText,
    notPublished, keptLabel, keptConsequence, selfSteps, requestAsk, pushedText, cleanupBlock, isGone, isReviewer, unreadPRs, firstLayout };
})();

if (typeof module !== 'undefined') module.exports = reviewstageutil;
