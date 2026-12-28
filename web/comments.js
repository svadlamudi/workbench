'use strict';
// comments.js: the Comments pane (D39, D42), on the one pane anatomy (paneutil.js, pane.js): every
// comment of a review through its whole life, as Drafts | Open | Resolved tabs with a fold line per
// round in each (commentsutil.tabsModel). A row is the shared comment row (paneutil.commentRow): its
// state glyph, where it is, its first words, the bot on an agent's and a state word where it differs
// from its round's most; a click or Enter opens the row in place. Where the editor can draw the
// comment (D44: the editor is the detail) it goes to it there, flashing it, and the row stays compact:
// a draft's meta, what came of it, the reply box and its actions with their keys (E edit, R reply,
// X resolve, Space leave out, M move an outdated draft, ⌫ discard with Undo; O goes to the editor
// again, out from under a maximized pane). Where it cannot (maximized, a capture or a document, no
// diff of the file) the row opens full, with the code line and the words as well. The row's ⋯ and a right click open the same menu, in the same words. A round line carries
// the round's small outcome bar (its counts are the bar's tooltip); a queued round's line holds
// Send now, Edit and Cancel round. There is no detail column at any size: maximized the list has the
// width, the three tabs are one bar across the top, and the picked comment's history and the other
// comments of its file stand beside the list. J / K move over rows and round lines alike, [ ] step the
// tabs, Esc closes the open row. There is no refresh key: Refresh, Round options… and Copy Drafts as
// Text are in the slot head's ⋯. It registers the header's Send round N (builder) and Review &
// publish N… (reviewer), which own the orange. Beside the review's own comments it lists the PR
// reviewers' threads on GitHub (commentsutil.ghComments of the PRs pane's read, CB.prFeedback), marked with
// GitHub's mark and the reviewer, each in the round that sent it to the agent (a round of PR feedback,
// or Include in round) or under "On GitHub" at the top, open or resolved as GitHub has them; All |
// Ours | GitHub keeps the list to some. Their Reply on GitHub (after its 5s hold with Undo), Resolve
// and Unresolve are the PRs pane's own (CB.prFeedback.write), and Open on GitHub opens the thread there.
(() => {
  const CB = window.CB, U = commentsutil, R = reviewutil, P = paneutil, RU = roundsutil;
  const host = document.createElement('div');
  host.className = 'cm-pane tp pa cm';
  host.tabIndex = 0;
  // the list's own stop is named and shows its focus (walkthrough #6): a reader hears what it is on
  host.setAttribute('role', 'region');
  host.setAttribute('aria-label', 'Comments');
  if (window.wordclip) wordclip.watch(host); // a row's words cut where a word ends (wordclip.js, w123c)
  let selected = '', openId = '', replying = '', shownHTML = '';
  // unsent holds the words typed in a reply box until they went: the box closed (Esc, another row, a
  // tab) or drawn again keeps them for its next opening (Z6-07), a GitHub reply's while it is held
  const unsent = new Map();
  const tabs = new Map(), foldsSeen = new Map(); // workspace → the tab picked; workspace + tab → {fold id: open}
  const escHtml = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const ws = () => (CB.reviews && CB.reviews.available() ? CB.reviews.workspace() : '');
  const stateOf = path => (path && CB.reviews && CB.reviews.available() ? CB.reviews.state(path) : null);
  const commentsOf = path => { const st = stateOf(path); return st ? st.comments : []; };
  const reviewerAt = path => !!(path && CB.changes && CB.changes.reviewSpace(path));
  // ghOf are the reviewers' threads of a workspace's PRs as rows (commentsutil.ghComments), worked out
  // once per read of the feedback and of the review; none while GitHub is off or nothing was read.
  let ghMemo = { fb: null, st: null, out: [] };
  function ghOf(path) {
    const fb = CB.prFeedback && CB.prFeedback.github() ? CB.prFeedback.feedback(path) : null, st = stateOf(path);
    if (!fb) return [];
    if (ghMemo.fb !== fb || ghMemo.st !== st) ghMemo = { fb, st, out: U.ghComments(fb, st, { refOf: prsutil.refOf, draftBody: prsutil.draftBody }) };
    return ghMemo.out;
  }
  // feedbackFor reads the feedback of a workspace's PRs once, as the pane first shows for it; the
  // PRs pane reads it again as its own reads and writes go (pr-feedback draws the list again).
  const askedGH = new Set();
  function feedbackFor(path) {
    if (!path || !CB.prFeedback || !CB.prFeedback.github() || askedGH.has(path) || CB.prFeedback.feedback(path) || CB.prFeedback.reading(path)) return;
    askedGH.add(path);
    CB.prFeedback.load(path).catch(() => {});
  }
  const sources = new Map(); // workspace → the filter picked: all, ours or github
  const sourceOf = path => sources.get(path) || 'all';
  // cancelling holds the queued rounds whose Cancel round is held ('<workspace>#r<n>'): off the list meanwhile
  const cancelling = new Set();
  const modelOf = (path, st) => {
    const m = U.tabsModel(st, { reviewer: reviewerAt(path), github: ghOf(path), source: sourceOf(path) });
    if (cancelling.size && m.folds.open) m.folds.open = m.folds.open.filter(f => !cancelling.has(`${path}#${f.id}`));
    return m;
  };
  const find = id => commentsOf(ws()).find(c => c.id === id) || ghOf(ws()).find(c => c.id === id) || null;
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  const list = v => (Array.isArray(v) ? v : []);

  function repoCount() {
    const ch = typeof S !== 'undefined' && S && S.changes;
    return ch && Array.isArray(ch.repos) ? ch.repos.length : 0;
  }

  // moveHTML is an outdated draft's choices (FX02): move it to the line suggested on the new code,
  // rewrite it there, or drop it.
  const moves = new Map();
  const moveHTML = c => {
    if (!c || c.status !== 'outdated' || c.round || !reviewerAt(ws()) || !CB.reviewFlow) return '';
    const m = moves.get(c.id), line = m && m.line > 0 ? m.line : 0;
    return `<div class="cm-move" data-id="${escHtml(c.id)}"><span class="cm-move-note">${escHtml(reviewstageutil.outdatedNote(c.start))}</span>`
      + (line ? `<button class="btn" data-act="move" data-line="${line}" title="Anchors the draft on line ${line} of the new code">Move to new line ${line}</button>`
        : `<button class="btn" data-act="move" disabled title="${m ? 'No matching line on the new code: Rewrite it' : 'Looking for its line on the new code…'}">Move to new line</button>`)
      + `<button class="btn" data-act="rewrite" title="${line ? `Moves it to line ${line} and opens it to rewrite` : 'Opens it to rewrite'}">Rewrite</button>`
      + '<button class="btn" data-act="drop" title="Deletes the draft; nothing posts">Drop</button></div>';
  };
  // load reads the review and keeps the one answer state (paneutil.answerOf): a server that cannot
  // be reached is said once, in the pane (with what it last showed under it), never as an empty list.
  let down = false;
  const load = (path, opts) => CB.reviews.load(path, opts).then(r => { if (down) { down = false; render(); } return r; }, err => { if (P.unreached(err) && !down) { down = true; shownHTML = ''; render(); } throw err; });
  function readMoves() {
    const path = ws();
    if (!path || !CB.reviewFlow || !commentsOf(path).some(c => c.status === 'outdated' && !c.round)) return;
    CB.reviewFlow.movesOf(path).then(m => {
      const sig = [...m.values()].map(x => x.id + ':' + x.line).join(',');
      if (sig === [...moves.values()].map(x => x.id + ':' + x.line).join(',')) return;
      moves.clear();
      for (const [id, x] of m) moves.set(id, x);
      render();
    }).catch(() => {});
  }

  const sentence = U.sentenceOf;
  // wordsHTML is a comment's words rendered (CB.pane.words), so nothing reads as asterisks and hash
  // marks.
  const wordsHTML = body => CB.pane.words(body);

  // pushHTML says the author pushed while you draft (reviewflow's watcher read): what changed, and
  // Update to latest, which never runs on its own.
  function pushHTML(path, reviewer) {
    const n = reviewer && CB.reviewFlow && CB.reviewFlow.pushNotice ? CB.reviewFlow.pushNotice(path) : null;
    if (!n) return '';
    const links = n.links.map(l => `<a class="tp-link cm-push-link" href="${escHtml(l.href)}" target="_blank" rel="noopener" title="Opens on GitHub what changed in ${escHtml(l.ref)}">What changed${P.ic('ext', 11)}</a>`).join('');
    return `<div class="cm-push" role="status">${P.ic('commit', 13)}<span class="cm-push-text" title="${escHtml(n.text)}">${escHtml(n.text)}</span>${links}`
      + `<button class="tp-btn" data-act="update" title="Moves the worktrees to the new heads; drafts on changed lines show as outdated, with Move. Never automatic.">Update to latest</button></div>`;
  }

  // submitHTML is a review space's foot (r16): Submit review, a filled neutral button (the header
  // keeps the orange) that opens the Submit dialog in place (reviewflow.js), "Submit 8 to GitHub…"
  // while drafts go; off, with the reason as its tooltip and a line beside it, while nothing can go.
  function submitHTML(path, reviewer) {
    const F = CB.reviewFlow;
    if (!reviewer || !F || typeof F.whyNotSubmit !== 'function') return '';
    const n = F.submitCount(path), why = F.whyNotSubmit(path), label = U.publishLabel(n);
    const tip = why || 'Each PR\'s verdict, summary and preview, then it posts to GitHub as you';
    return `<div class="cm-submit" title="${escHtml(tip)}"><button class="cm-submit-btn" data-act="submit"${why ? ' disabled' : ''} title="${escHtml(tip)}">${escHtml(label)}${P.kbd('⌘↵')}</button>`
      + `${why ? `<span class="cm-submit-why">${escHtml(why)}</span>` : ''}</div>`;
  }

  const lineOf = c => (c.kind ? '' : R.lineLabel ? String(R.lineLabel(c.start, c.end)).replace(/^L/, '') : String(c.start || ''));
  const codeOf = c => (c.kind === 'doc' ? String((c.doc && c.doc.quote) || '') : String(c.anchor || '')).split('\n').find(l => l.trim()) || '';

  // metaHTML is an open draft's meta, as its card in the diff reads it (review.js draftRow): its
  // tick and state, its severity and triage chips, "draft k of N".
  function metaHTML(c, reviewer) {
    const x = U.draftMeta(c, commentsOf(ws()), { reviewer });
    return `<div class="cm-meta"><button class="cb-cm-tick" data-cm="out" role="checkbox" aria-checked="${x.on}" title="${escHtml(x.tip)}">${x.on ? P.ic('check', 12) : ''}</button>`
      + `<span class="cb-cm-in${x.on ? ' on' : ''}">${escHtml(x.state)}</span><span class="cb-cm-sev cb-cm-sev-${escHtml(x.sev)}">${escHtml(x.sev)}</span>`
      + `<span class="cb-cm-triage cb-cm-t-${escHtml(x.triage)}">${escHtml(x.chip)}</span>`
      + (x.at ? `<span class="pa-q" title="J / K step the drafts">draft ${x.at.k} of ${x.at.n}</span>` : '') + '</div>';
  }

  // detailHTML is an open row. Full: the line it is on, its words, a draft's meta, what came of it,
  // the reply box where an answer waits on you (or R was pressed), and its actions with their keys.
  // Compact, while the editor beside draws the comment inline (commentsutil.openShape): all but the
  // line and the words, which the editor shows.
  function detailHTML(c, life, reviewer, shape = 'full') {
    if (c.gh) return ghDetailHTML(c, life);
    const r = c.resolution || {}, code = codeOf(c), draft = life.tab === 'drafts';
    const out = r.did ? `<div class="cm-out" data-st="${life.st}">${P.avatar('bot')}${wordsHTML(r.did)}</div>` : '';
    // a reply drafted to it shows under its thread, till it goes with the next round; a reply in
    // Drafts says what it answers (Z6-06)
    const all = commentsOf(ws()), parent = draft ? U.replyOf(c, all) : null;
    const replies = draft ? '' : U.repliesOf(c, all).map(x => `<div class="cm-out cm-rep" data-id="${escHtml(x.id)}">${P.avatar('')}${wordsHTML(x.body)}<span class="pa-q">${escHtml(reviewer ? 'draft · publishes with your next review' : 'draft · goes with the next round')}</span></div>`).join('');
    const answers = parent ? `<div class="cm-out cm-re">${P.ic('comment', 12)}<span class="pa-q">${escHtml(`In reply to: ${P.leadLine(parent.body).text}`)}</span></div>` : '';
    const proof = list(r.evidence).map(x => `<div class="cm-evd">${P.ic('file', 12)}<span>${escHtml(x)}</span></div>`).join('') + (r.verified ? `<div class="cm-evd">${P.ic('check', 12)}<span>checked by the agent</span></div>` : '');
    const box = life.tab !== 'drafts' && (life.st === 'you' || replying === c.id) ? P.replyBox({ placeholder: life.st === 'skip' ? 'Ask again…' : 'Reply…', editing: replying === c.id }) : '';
    const acts = U.rowActs(c, life).map(a => P.btn(a.label, { key: a.key, quiet: a.quiet, data: { cm: a.id }, ...(a.why ? { disabled: true, tip: a.why } : {}) })).join('')
      + (c.kind ? '' : P.btn('Ask the agent', { quiet: true, data: { cm: 'ask' }, ...(draft ? { tip: 'Puts this comment in the Agent pane\'s composer as a question; nothing sends until you do' } : { disabled: true, tip: 'Only a draft can be asked about: the agent has this one' }) }));
    const rest = `${draft ? metaHTML(c, reviewer) : ''}${answers}${out}${proof}${replies}${box}${acts ? `<div class="tp-btns">${acts}</div>` : ''}`;
    return shape === 'compact' ? rest : `${P.codeLine(lineOf(c), code.trim())}${wordsHTML(c.body)}${rest}`;
  }

  // ghDetailHTML is a GitHub thread's open row: where it is on its PR, its words, the replies under
  // it, a write on its way, the reply box (Reply on GitHub posts after a 5s hold with Undo) and its
  // actions: Reply on GitHub, Resolve or Unresolve, Open on GitHub.
  function ghDetailHTML(c, life) {
    const g = c.gh, busy = CB.prFeedback && CB.prFeedback.busy(ws(), g.id);
    const where = `<div class="cm-ghw">${P.avatar('gh:' + g.author)}<span class="pa-q">${escHtml(`${g.ref}${c.file ? ` · ${c.file}${c.end ? `:${lineOf(c)}` : ''}` : ''} · ${P.when(c.created)}`)}</span></div>`;
    const replies = list(g.replies).map(x => `<div class="cm-ghr">${P.avatar('gh:' + x.author)}<div class="cm-ghrb">${wordsHTML(x.body)}</div></div>`).join('');
    const box = replying === c.id ? P.replyBox({ placeholder: 'Reply on GitHub…', editing: true }).replace('adds it', 'posts it') : '';
    const acts = U.rowActs(c, life).map(a => (a.id === 'github' ? `<a class="tp-btn tp-quiet" href="${escHtml(g.url)}" target="_blank" rel="noopener noreferrer" data-cm-gh="open">${escHtml(a.label)}${P.ic('ext', 11)}</a>`
      : P.btn(a.label, { key: a.key, quiet: a.quiet, data: { cm: a.id }, disabled: !!busy }))).join('');
    return `${where}${wordsHTML(c.body)}${replies}${busy ? `<div class="cm-ghbusy" role="status">${P.glyph('run', '')}<span>Writing to GitHub…</span></div>` : ''}${box}<div class="tp-btns">${acts}</div>`;
  }

  // The editor is the detail (D44) where it draws the comment: inline holds the ids of the comments
  // seen drawn in the diff on their row's last opening. maxed: a maximized pane covers the editor.
  const inline = new Set();
  const maxed = () => !!CB.panes && typeof CB.panes.maximized === 'function' && ['left', 'right', 'bottom'].some(s => CB.panes.maximized(s));
  const shapeOf = c => U.openShape(c, { maxed: maxed(), inline: inline.has(c.id) });
  const cardShown = id => { const el = document.querySelector(`.cb-cm[data-id="${CSS.escape(id)}"]`); return !!el && el.getClientRects().length > 0 && !host.contains(el); };
  const editorRoom = () => { const ed = document.getElementById('editorWrap'); return !!ed && ed.getClientRects().length > 0 && ed.getBoundingClientRect().width >= EDITOR_MIN; };
  const EDITOR_MIN = 240, CARD_WAIT = 1200, CARD_TICK = 60;
  // seeInline goes to the comment in the editor and keeps the row compact while the diff draws it
  // there; once it does not within CARD_WAIT (no diff of the file, no room), the row opens full.
  function seeInline(id) {
    const t0 = performance.now();
    const look = () => {
      if (openId !== id) return;
      if (cardShown(id)) { if (!inline.has(id)) { inline.add(id); render(); } return; }
      if (performance.now() - t0 < CARD_WAIT) { setTimeout(look, CARD_TICK); return; }
      if (inline.delete(id)) render();
    };
    return show(id).then(ok => { if (ok === false && inline.delete(id)) render(); else look(); return ok; });
  }

  // rowHTML is a comment's row. common is the word most rows of its fold share (commentsutil.
  // commonWord), which those rows leave to their glyph. No tooltip: the row shows its words, and a
  // click opens the rest.
  // placeShared is how much of each code row's file name another file of the list begins with too
  // (paneutil.placeSplits): files alike give way in what they share (a3-64)
  let placeShared = new Map();

  // ---- a long list (perf #7): past LONG rows in the tab, the list draws the rows in view and MARGIN
  // rows either side of them; the rest are gaps of their height (.cm-gap), and a folded round or
  // section is drawn empty until it opens. Fold lines and section heads are always drawn. The open,
  // picked and focused rows are always drawn. cut is the window of the draw under way: its units
  // (a fold line, a head or a row each) from..to, the unit of each row and fold line drawn (at), and
  // u, the unit counted to. units is how many the last long draw counted; rowH a row's height as
  // measured, for the gaps and the window.
  const LONG = 150, MARGIN = 24;
  let cut = null, units = 0, rowH = 24, aim = null, lastCut = null;
  const gapHTML = n => `<div class="cm-gap" aria-hidden="true" style="height:${n * rowH}px"></div>`;
  function rowsIn(items, one) {
    if (!cut) return items.map(one).join('');
    let html = '', gap = 0;
    for (const c of items) {
      const u = cut.u++;
      cut.at.set(c.id, u);
      if ((u < cut.from || u >= cut.to) && !cut.keep.has(c.id)) { gap++; continue; }
      if (gap) { html += gapHTML(gap); gap = 0; }
      html += one(c);
    }
    return html + (gap ? gapHTML(gap) : '');
  }
  // windowOf is the units to draw: around the rows in view, or where aim asks (J / K past the rows
  // drawn: the row's unit; Home / End: the first or the last). The rows drawn last are measured
  // first, while the page is laid out.
  function windowOf() {
    measureRows();
    const body = host.querySelector('.cm-body'), h = (body && body.clientHeight) || host.clientHeight || 600, top = body ? body.scrollTop : 0;
    const span = Math.ceil(h / rowH) + 2 * MARGIN, a = aim;
    aim = null;
    const from = a === 'first' ? 0 : a === 'last' ? Math.max(0, units - span) : typeof a === 'number' ? Math.max(0, a - (span >> 1)) : Math.max(0, Math.floor(top / rowH) - MARGIN);
    return { from, to: from + span };
  }
  // reach draws the rows J / K go to before they move (CB.pane.rows' reach): the first or last, or
  // the row's neighbours where it sits at the edge of the rows drawn
  function reach(how, el) {
    if (!lastCut) return;
    if (how === 'first' || how === 'last') { aim = how; render(); return; }
    const id = el && (el.matches('.pa-row') ? el.dataset.id : el.closest('.pa-rf') ? 'f:' + el.closest('.pa-rf').dataset.fold : ''), u = id ? lastCut.at.get(id) : undefined;
    if (u == null || (u - 3 >= lastCut.from && u + 3 < lastCut.to)) return;
    aim = u;
    render();
  }
  function rowHTML(c, m, common = '', { short = false, key = '' } = {}) {
    const life = m.life(c), draft = life.tab === 'drafts', on = c.id === openId, word = life.word || (draft && U.editedByYou(c) ? 'edited' : draft && !U.included(c) ? 'left out' : '');
    const lead = P.leadLine(c.body), place = short ? U.shortPlace(c, { key }) : U.placeOf(c), parent = draft ? U.replyOf(c, commentsOf(ws())) : null;
    return P.commentRow({ id: c.id, st: life.st, place, shared: placeShared.get(place) || 0, text: parent ? `Reply: ${lead.text}` : lead.text,
      tip: parent ? `In reply to: ${P.leadLine(parent.body).text}` : '', tag: lead.tag, who: U.whoOf(c), word: word === common ? '' : word,
      tone: life.tone, open: on, detail: on ? detailHTML(c, life, m.reviewer, shapeOf(c)) : '', out: draft && !U.included(c), data: on ? { shape: shapeOf(c) } : {} }) + moveHTML(c);
  }

  // statsOf are the rounds as Rounds draws them (roundsutil.roundStats), by number: a round line's
  // glyph, its words and its small bar are the same in both panes.
  // roundCtx is what a round's one state reads beside the round (reviewutil.roundPhase): what the
  // agent does, as the header chip reads it, and the round whose Send was just clicked.
  const sendingNow = () => { const s = CB.reviews && typeof CB.reviews.sending === 'function' ? CB.reviews.sending(ws()) : null; return s ? +s.round || 0 : 0; };
  const roundCtx = () => ({ agent: R.agentOf(CB.inventory && typeof CB.inventory.get === 'function' ? CB.inventory.get(ws()) : null), sending: sendingNow() });
  function statsOf(st) {
    const stats = RU.roundStats(st, roundCtx());
    return { list: stats, byN: new Map(stats.map(s => [s.n, s])), scale: RU.scaleOf(stats).n };
  }

  // ---- pa-scale (D43): the visual, and the picked thread's history beside the list

  const partsTip = s => s.parts.map(p => `${p[1]} ${p[2]}`).join(' · ');
  // lineHTML is the pane's visual as one line, clipped to its column: the rounds' convergence small
  // and the newest round's outcome bar with its count. The numbers of the rounds are the picture's
  // label, never text beside it (Rule 0.8). None before a round is sent.
  function lineHTML(stats) {
    const s = stats.list[0];
    if (!s) return '';
    const c = RU.convOf(stats.list), said = U.roundSaid(s);
    return `<div class="cm-vl">${P.convMini(RU.recentCols(c.cols)).replace('pa-conv-mini', 'pa-conv-mini rd-tiny').replace(/aria-label="[^"]*"/, `aria-label="${escHtml(c.text)}" title="${escHtml(c.text)}"`)}`
      + `<span class="cm-vlb" title="${escHtml(`${s.title}: ${partsTip(s)}`)}">${s.total ? P.stack(s.parts, { small: true }) : ''}</span><span class="pa-q">${escHtml(`${s.title} · ${said}`)}</span></div>`;
  }
  // bandHTML is the visual where the pane is wide (maximized): Drafts | Open | Resolved as the parts
  // of one bar, each as wide as its count and each its tab, so the band is the tabs and a count
  // shows once.
  function bandHTML(m, tab) {
    const parts = U.bandOf(m, tab), most = Math.max(1, ...parts.map(p => p.count));
    return `<div class="cm-band" role="tablist" aria-label="Comments by state">${parts.map(p => `<button class="cm-bt" role="tab" data-cm-tab="${p.id}" aria-selected="${p.on}" style="flex-grow:${(0.35 + p.count / most).toFixed(3)}">`
      + `<span class="pa-stack"><i class="${p.kind}" style="flex:1"></i></span><span class="cm-btl"><b>${p.count}</b> ${escHtml(p.label)}</span></button>`).join('')}</div>`;
  }

  const sameFile = (a, b) => (a.kind || '') === (b.kind || '') && (a.kind === 'doc' ? (a.doc || {}).name === (b.doc || {}).name : a.kind === 'media' ? (a.media || {}).name === (b.media || {}).name : a.file === b.file);
  // ctxHTML is the picked comment's context, a column beside the list where the pane is wide: "This
  // thread", who commented and when, when the round reached the agent, and what came of it; then
  // the comments of its file in line order, the picked one marked as the selection, a click going
  // to another. No code: the editor is where code shows (D44). Nothing with no comment picked.
  function ctxHTML(c, m, st, stats) {
    if (!c) return '';
    const r = c.resolution || {}, round = c.round ? list(st.rounds).find(x => x.n === c.round) : null, s = round && stats ? stats.byN.get(round.n) : null;
    // the moment the round is dated by in both panes (roundsutil.roundStat's when)
    const reached = round && (round.delivered || round.deliveredAt) ? (s && s.when ? new Date(s.when).toISOString() : round.deliveredAt || round.submitted) : '';
    const at = t => (t ? `<span class="pa-q" title="${escHtml(P.whenTip(t))}">${escHtml(P.when(t))}</span>` : '');
    const ev = (who, text, meta) => `<div class="cm-ev">${P.avatar(who)}<span>${escHtml(text)}</span><span class="pa-sp"></span>${meta}</div>`;
    const events = c.gh ? [ev('gh:' + c.gh.author, `${c.gh.author} commented on ${c.gh.ref}`, at(c.created)), ...list(c.gh.replies).map(x => ev('gh:' + x.author, `${x.author} answered`, at(x.at))),
      c.round ? ev('you', `Sent to the agent in round ${c.round}`, round ? at(round.submitted) : '') : '', c.status === 'resolved' ? ev('gh:' + c.gh.author, 'Resolved on GitHub', '') : ''].join('') : [ev(c.author ? 'bot' : 'you', `${c.author ? sentence(c.author) : 'You'} commented${c.round ? ` in round ${c.round}` : ''}`, at(c.created)),
      round && R.roundPhase(round).id === 'queued' ? ev('you', 'Queued for the agent', at(round.queuedAt)) : '',
      reached ? ev('bot', 'Agent picked it up', at(reached)) : '',
      c.status === 'resolved' ? ev(r.did ? 'bot' : 'you', r.declined ? 'Skipped' : 'Resolved', at(c.updated)) : ''].join('');
    const also = Object.values(m.folds).flat().flatMap(f => f.items).filter(x => sameFile(c, x)).sort((a, b) => (a.start || 0) - (b.start || 0)), name = c.kind ? U.sectionOf(c).name : c.file;
    const rows = also.length > 1 ? also.map(x => { const life = m.life(x); return `<button class="cm-also${x.id === c.id ? ' sel' : ''}" data-cm-go="${escHtml(x.id)}"${x.id === c.id ? ' aria-current="true"' : ''}>${P.glyph(life.st)}<span class="pa-pl">${escHtml(x.kind ? U.shortPlace(x) : `L${lineOf(x)}`)}</span><span class="tp-tx">${escHtml(P.leadLine(x.body).text)}</span></button>`; }).join('') : '';
    return `<div class="cm-ctx" data-id="${escHtml(c.id)}"><div class="cm-cs"><div class="tp-h">This thread</div>${events}</div>`
      + `${rows ? `<div class="cm-cs np"><div class="tp-h">On <button class="cm-on-link" data-cm-place="${escHtml(c.id)}" title="Show ${escHtml(name)} at this comment">${escHtml(name)}</button><span class="pa-sp"></span><span class="pa-q">${also.length}</span></div>${rows}</div>` : ''}</div>`;
  }

  function foldHTML(f, m, st, stats, tab, opened) {
    const s = f.kind === 'round' ? stats.byN.get(f.n) : null, round = s ? s.round : null;
    let meta = f.meta || '', right = '', glyph = f.st || 'open', pre = '', keys = '';
    if (f.kind === 'drafting') {
      // the moment Send is clicked the round reads sending, until the server's answer lists it below
      if (!m.reviewer && sendingNow() === Math.max(1, st.round || 1)) { glyph = 'run'; meta = 'sending to the agent…'; }
      else { right = `<span class="pa-q">${escHtml(f.hint)} ${P.kbd('⌘↵')}</span>`; keys = wbutil.ariaKeys('Mod+Enter', /Mac|iPhone|iPad/.test(navigator.platform || '')); }
    } else if (s) {
      // the round's one state (reviewutil.roundPhase), said here once and on no row under it
      const ph = s.phase.id, tip = partsTip(s);
      glyph = ph === 'stopped' ? s.state : U.foldGlyph(tab, f.items, m.life, { live: s.live, queued: ph === 'queued' });
      meta = ph === 'sending' ? 'sending to the agent…' : ph === 'queued' ? `queued ${P.when(round.queuedAt)} · ${R.queuedWhy(s.phase)}`
        : `sent ${P.when(s.when)}${ph === 'working' || ph === 'stopped' ? ` · ${s.phase.word}` : ''}`;
      right = s.total ? `<span class="cm-bar" role="img" title="${escHtml(tip)}" aria-label="${escHtml(tip)}">${P.stack(s.parts, { of: stats.scale, small: true })}</span>` : '';
      const notYet = R.sendNowWhy(round); // Z7-09: off, with the reason, while the agent starts
      if (f.queued && ph === 'queued' && tab === 'open') pre = `<div class="tp-btns cm-qa" data-round="${f.n}">${m.reviewer ? '' : `<button class="tp-btn" data-act="sendnow"${notYet ? ` disabled title="${escHtml(notYet)}"` : ' title="Interrupts the agent and sends the round now"'}>Send now</button>`}`
        + '<button class="tp-btn" data-act="unqueue" title="Takes the round back: its comments are drafts again">Edit</button>'
        + '<button class="tp-btn tp-quiet" data-act="cancel" title="Drops the round: its comments are resolved, and can be reopened">Cancel round</button></div>';
    } else if (f.kind === 'review') { glyph = tab === 'resolved' ? 'ok' : 'wait'; meta = `on GitHub · ${f.total} published`; }
    else if (f.kind === 'github') { glyph = tab === 'resolved' ? 'ok' : 'open'; }
    else if (f.kind === 'round' && !f.n) { glyph = U.foldGlyph(tab, f.items, m.life); meta = U.outsideMeta(f.items, tab, P.when); }
    const moved = f.moved ? `<div class="cm-moved">${P.glyph('ok', '')}${f.moved} ${m.reviewer || f.kind === 'review' ? 'resolved' : 'fixed'} in ${escHtml(f.label.toLowerCase())} moved to Resolved</div>` : '';
    const common = U.commonWord(f.items, m.life);
    if (cut) { cut.at.set('f:' + f.id, cut.u++); if (!opened) return P.foldLine({ id: f.id, st: glyph, label: f.label, meta, tip: meta, right, open: false, dim: f.dim, body: '', keys }); }
    return P.foldLine({ id: f.id, st: glyph, label: f.label, meta, tip: meta, right, open: opened, dim: f.dim, body: pre + sectionsHTML(f, m, common) + moved, keys });
  }

  // sectionsHTML is a fold's rows under heads by what they are on (commentsutil.sectionsOf, r21 A2):
  // Code (by repo in a space of several), the Plan, each QA report, each other document, Media; the
  // rows alone where they are all on one thing. Under a head a row's place drops what the head says.
  // A head folds, kept per workspace (secShut); it is no stop of J / K, and its Open goes where the
  // section lives: Code to the Changes pane, a document or the captures as a row's place does (goTo).
  const SEC_ICON = { code: 'diff', plan: 'plan', qa: 'qa', doc: 'ticket', media: 'image' };
  // SEC_GO names where a head's button goes, beside a tab called Open (Z6-08)
  const SEC_GO = { code: 'Changes', plan: 'Plan', qa: 'Report', doc: 'Document', media: 'Captures' };
  const secShut = new Map(); // workspace → the fold/section keys folded
  const shutOf = path => { if (!secShut.has(path)) secShut.set(path, new Set()); return secShut.get(path); };
  function sectionsHTML(f, m, common) {
    const dirs = ((typeof S !== 'undefined' && S && S.changes && S.changes.repos) || []).map(r => r.path).filter(d => typeof d === 'string');
    const secs = U.sectionsOf(f.items, { repoOf: dirs.length > 1 ? rel => R.repoOf(rel, dirs) : null });
    if (!U.heads(secs)) return rowsIn(f.items, c => rowHTML(c, m, common));
    const key = (stateOf(ws()) || {}).key || '', shut = shutOf(ws()), rows = items => rowsIn(items, c => rowHTML(c, m, common, { short: true, key }));
    return secs.map(s => {
      const fk = `${f.id}/${s.id}`;
      if (cut) cut.u++;
      // a long list leaves a folded section's rows out until it opens (the toggle draws them)
      const inner = cut && shut.has(fk) ? '' : s.repos ? s.repos.map(r => `<div class="cm-repo">${escHtml(r.repo || 'root')}<span class="pa-q">${r.items.length}</span></div>${(cut ? cut.u++ : 0, rows(r.items))}`).join('') : rows(s.items);
      const tip = s.kind === 'code' ? 'Open the Changes pane' : `Show ${s.name}`, go = SEC_GO[s.kind] || 'Show';
      return `<details class="cm-sec" data-sec="${escHtml(fk)}" data-kind="${s.kind}"${shut.has(fk) ? '' : ' open'}><summary class="cm-sec-h" tabindex="-1">${CB.icon ? CB.icon(SEC_ICON[s.kind], 12, 'cm-sec-ic') : ''}<span class="nm">${escHtml(s.name)}</span><span class="pa-q">${s.items.length}</span><span class="pa-sp"></span>`
        + `<button class="cm-sec-open" data-cm-sec="${escHtml(s.id)}" data-cm-first="${escHtml(s.items[0].id)}" tabindex="-1" title="${escHtml(tip)}">${go}</button></summary>${inner}</details>`;
    }).join('');
  }
  // openSection is a head's Open: Code is the Changes pane, the rest where its first row's place goes
  const openSection = (id, first) => { if (id === 'code') { if (CB.panes) CB.panes.show('changes', 'comments'); return; } goTo(first); };

  // srcBarHTML is All | Ours | GitHub with their counts, while the workspace's PRs have threads of
  // reviewers; a pick holds for the workspace.
  const srcBarHTML = m => (m.sources.length ? P.bar({ chips: m.sources.map(x => ({ id: x.id, label: x.label, count: x.count, on: x.on, tip: x.id === 'github' ? 'The PR reviewers\' threads on GitHub' : x.id === 'ours' ? 'This review\'s comments' : '' })), attr: 'data-cm-src' }) : '');
  CB.pane.bar(host, { attr: 'data-cm-src', filter: id => { const path = ws(); if (!path) return; sources.set(path, id); openId = ''; replying = ''; render(); } });

  const TEACH = [{ key: 'C', text: 'on the lines selected in a diff, or the gutter\'s +' }, { key: 'C', text: 'on a passage of the plan or the report' }, { icon: 'image', text: 'drag a box on a capture or a recording' }];
  const NONE = { drafts: 'No drafts. Comment on a changed line, a plan passage or a capture; your drafts and the reviewer\'s collect here.', open: 'Nothing open: every comment sent is resolved.', resolved: 'Nothing resolved yet.' };
  function emptyHTML(m, tab) {
    if (!m.empty) return `<div class="tp-none cm-none">${escHtml(NONE[tab])}</div>`;
    return P.empty({ title: 'No comments yet', rows: TEACH, action: P.btn('Open Changes', { data: { act: 'changes' } }),
      foot: m.reviewer ? 'The reviewer agent\'s drafts land here too. Nothing reaches GitHub until you publish.' : 'They stay drafts until you send them to the agent as a round.' });
  }

  const tabOf = (path, m) => { const t = tabs.get(path); return t && m.tabs.some(x => x.id === t) ? t : U.firstTab(m); };
  const seenOf = (path, tab) => { const k = path + '#' + tab; if (!foldsSeen.has(k)) foldsSeen.set(k, {}); return foldsSeen.get(k); };
  const modelNow = () => { const path = ws(), st = stateOf(path); return st ? modelOf(path, st) : null; };

  // keepFolds notes how the folds drawn stand, before the pane draws again: a fold stays as it was left, per tab.
  let drawnFor = '';
  function keepFolds() {
    if (!drawnFor) return;
    if (!foldsSeen.has(drawnFor)) foldsSeen.set(drawnFor, {});
    for (const d of host.querySelectorAll('.pa-rf[data-fold]')) foldsSeen.get(drawnFor)[d.dataset.fold] = d.open;
    // the sections as the reader left them, read before the list draws again (a toggle event comes a
    // task after the click, maybe after the drawing)
    const shut = shutOf(drawnFor.split('#')[0]);
    for (const d of host.querySelectorAll('.cm-sec[data-sec]')) { if (d.open) shut.delete(d.dataset.sec); else shut.add(d.dataset.sec); }
  }

  // loadingHTML is the first load, on the one loading contract (paneutil.loading): nothing at first,
  // then skeleton rows, then "Still loading…", then Try again, until the review is read.
  const loadKey = path => `comments ${path}`;
  CB.on('booted', () => soon());
  const loadingHTML = path => P.loading({ rows: 4, waited: CB.pane.waiting(loadKey(path), () => { if ((ws() || 'boot') === path && !stateOf(path)) { shownHTML = ''; render(); } }).waited() });

  // ---- drawing (perf #7): the pane draws only while it shows. Hidden, a change marks it stale
  // and it draws once as it shows again (CB.rpTabs.comments.show, the pane event, its size); an
  // event draws in the next frame, once however many come (soon; a timer stands in where no frame
  // comes, as in a headless browser). An inventory build or a workspace switch draws only where
  // what the pane reads of them changed (readSig): the workspace, the agent's state, the round
  // sending, the foot's Submit, a push noticed, the minute (the rows' "5m ago").
  const SOON_LATE = 100;
  let stale = true, frame = 0, drawnSig = '', shownFrame = '';
  // measureRows keeps a closed row's height as drawn, for the gaps and the window of a draw
  const measureRows = () => {
    const hs = [...host.querySelectorAll('.cm-body .pa-row:not([data-open])')].slice(0, 40).map(r => r.offsetHeight).filter(h => h > 0);
    if (hs.length) rowH = Math.max(16, Math.round(hs.reduce((a, b) => a + b, 0) / hs.length));
  };
  const showing = () => host.isConnected && host.getClientRects().length > 0;
  function soon() {
    stale = true;
    if (frame || !showing()) return;
    const run = () => { cancelAnimationFrame(frame); clearTimeout(late); frame = 0; if (stale) render(); }, late = setTimeout(run, SOON_LATE);
    frame = requestAnimationFrame(run);
  }
  function readSig() {
    const path = ws(), F = CB.reviewFlow, reviewer = reviewerAt(path), n = F && F.pushNotice && reviewer ? F.pushNotice(path) : null;
    return JSON.stringify([path, roundCtx(), reviewer && F && F.whyNotSubmit ? [F.submitCount(path), F.whyNotSubmit(path)] : 0, n ? n.text : '', Math.floor(Date.now() / 60000)]);
  }

  function render() {
    const path = ws(), st = stateOf(path), reviewer = reviewerAt(path);
    if (st || down) CB.pane.answered(loadKey(path));
    if (!CB.boot || CB.boot.done) CB.pane.answered(loadKey('boot'));
    if (!showing()) { stale = true; return; }
    stale = false;
    drawnSig = readSig();
    keepFolds();
    let drawing = '';
    const size = host.getBoundingClientRect(), tier = P.tierOf(size.width, size.height);
    host.dataset.tier = tier;
    let html = '', inner = '';
    if (!st) html = `<div class="tp-main"><div class="tp-body cm-body">${down ? P.unreachable() : path || (CB.boot && !CB.boot.done) ? loadingHTML(path || 'boot') : P.empty({ title: 'No comments yet', rows: TEACH })}</div></div>`;
    else {
      feedbackFor(path);
      const m = modelOf(path, st), tab = tabOf(path, m), folds = m.folds[tab], all = Object.values(m.folds).flat().flatMap(f => f.items);
      if (openId && !folds.some(f => f.items.some(c => c.id === openId))) { openId = ''; replying = ''; }
      if (selected && !all.some(c => c.id === selected)) selected = '';
      const stats = statsOf(st), sn = seenOf(path, tab);
      drawing = path + '#' + tab;
      placeShared = P.placeSplits(all.map(U.placeOf));
      const long = folds.reduce((n, f) => n + f.items.length, 0) > LONG;
      if (long) {
        const keepId = (document.activeElement && host.contains(document.activeElement) && (document.activeElement.closest('[data-id]') || {}).dataset) || {};
        cut = { ...windowOf(), u: 0, at: new Map(), keep: new Set([openId, selected, keepId.id || ''].filter(Boolean)) };
      }
      let list_;
      try { list_ = folds.map(f => foldHTML(f, m, st, stats, tab, U.foldOpen(f, sn))).join('') || emptyHTML(m, tab); } finally { if (cut) units = cut.u; lastCut = cut; cut = null; }
      const cur = openId ? all.find(c => c.id === openId) : null;
      const tabsHTML = P.tabs(m.tabs.map(t => ({ ...t, on: t.id === tab })), { attr: 'data-cm-tab', label: 'Comments by state' });
      inner = `${pushHTML(path, reviewer)}${srcBarHTML(m)}${tab === 'open' && U.openLine(m.open) ? `<div class="cm-parts" title="The Board's card counts the comments on current lines with your drafts as open, and names the outdated apart">${escHtml(U.openLine(m.open))}</div>` : ''}${list_}`;
      const body = `<div class="tp-body cm-body" role="list" style="--pa-pl:${P.placeCols(folds.flatMap(f => f.items).map(U.placeOf))}">${inner}</div>`, line = lineHTML(stats);
      // narrow, medium: tabs, the visual as a line, the list. short (docked bottom, 480 and wider):
      // tabs stacked at the left | the line over the list. wide (maximized): the tabs as one bar
      // across the top, then the list; the picked comment's history beside it (wide, and short
      // from 1100). A row opens in place at every size, and there is no column without content.
      const ctx = tier === 'wide' || (tier === 'short' && size.width >= P.TIER.ctx) ? ctxHTML(cur, m, st, stats) : '';
      const foot = submitHTML(path, reviewer);
      html = tier === 'wide' ? `<div class="tp-main cm-wide">${bandHTML(m, tab)}<div class="cm-cols">${body}${ctx}</div>${foot}</div>`
        : tier === 'short' ? `<div class="tp-main cm-short">${tabsHTML}<div class="cm-cols"><div class="cm-lcol">${line}${body}${foot}</div>${ctx}</div></div>`
          : `<div class="tp-main">${tabsHTML}${line}<div class="cm-cols">${body}</div>${foot}</div>`;
    }
    if (html !== shownHTML) {
      const top = (host.querySelector('.cm-body') || {}).scrollTop || 0, at = document.activeElement, had = host.contains(at) && at !== host;
      const key = had ? [(at.closest('[data-id]') || {}).dataset?.id || '', (at.closest('[data-fold]') || {}).dataset?.fold || '', at.matches('[data-pa="reply-field"]') ? at.value : null] : null;
      // the same list drawn again moves its rows (MO-panes-2); another tab or workspace is a new page.
      // A long list never moves (measuring its rows was most of a draw), and where only its rows
      // changed (the window moved as it scrolls) they are put in the list as it is, so the scroll
      // goes on.
      const frameOf = h => (inner ? h.replace(inner, () => '') : h), was = host.querySelector('.cm-body');
      if (lastCut && was && drawnFor === drawing && frameOf(html) === shownFrame) was.innerHTML = inner;
      else if (CB.pane.redraw) CB.pane.redraw(host, html, { fresh: !!lastCut || !(drawnFor === drawing && drawing) }); else host.innerHTML = html;
      shownHTML = html;
      shownFrame = frameOf(html);
      drawnFor = drawing;
      const l = host.querySelector('.cm-body');
      if (l && top && l !== was) l.scrollTop = top;
      const sel = selected && host.querySelector(`.pa-row[data-id="${CSS.escape(selected)}"]`);
      if (sel) sel.classList.add('sel');
      const field = host.querySelector('[data-pa="reply-field"]');
      if (field && key && key[2] != null) field.value = key[2];
      else if (field && unsent.has(replying)) field.value = unsent.get(replying);
      if (field) field.focus({ preventScroll: true });
      else if (had) {
        // gone (a round sent leaves the Drafts tab): the picked tab, never the bare list (walkthrough #6)
        const to = (key[0] && host.querySelector(`.pa-row[data-id="${CSS.escape(key[0])}"] > .tp-cr`)) || (key[1] && host.querySelector(`.pa-rf[data-fold="${CSS.escape(key[1])}"] > summary`))
          || host.querySelector('[data-cm-tab][aria-selected="true"]') || host;
        to.focus({ preventScroll: true });
      }
    }
    readMoves();
  }

  // clickEdit opens the card's edit box once the diff has drawn the card: it may land a moment after the file.
  function clickEdit(id, keys, tries) {
    const b = document.querySelector(`.cb-cm[data-id="${CSS.escape(id)}"] [data-c="edit"]`);
    if (b) { b.click(); if (keys) walkAfterEdit(); } else if (tries > 0) setTimeout(() => clickEdit(id, keys, tries - 1), 100);
  }

  // openDraft opens a comment where it lives: a code comment's diff; a capture or a document in the
  // pane that shows it, as goTo asks where the editor area is not beside Comments, and an Edit asks.
  function openDraft(c, { edit = false } = {}) {
    if (!c) return Promise.resolve(false);
    if (c.kind === 'media') { if (CB.artifacts) CB.artifacts.open(c.media && c.media.name); return Promise.resolve(true); }
    if (c.kind === 'doc') {
      const d = c.doc || {};
      if (d.role === 'plan' && CB.plan) CB.plan.show(d.name); else if (CB.artifacts) CB.artifacts.report(d.name);
      return Promise.resolve(true);
    }
    const keys = host.contains(document.activeElement);
    selected = c.id;
    return Promise.resolve(CB.reviews.open(ws() + '/' + c.file, c.id, edit)).then(ok => {
      if (edit) clickEdit(c.id, keys, 20);
      else if (keys && !host.contains(document.activeElement)) focusRow(c.id);
      return ok;
    });
  }

  // walkAfterEdit gives the keys back to the list once the box an edit opened from the walk closes
  // (saved or cancelled), so J / K go on from the draft edited.
  let walkTimer = 0;
  const composing = () => !!document.querySelector('.cb-rv-thread .cb-cm-edit, .cb-cm-float .cb-cm-edit');
  function walkAfterEdit() {
    clearInterval(walkTimer);
    let seen = composing(), ticks = 0;
    walkTimer = setInterval(() => {
      const open = composing();
      seen = seen || open;
      if (open && ++ticks < WALK_GIVE_UP) return;
      if (!open && !seen && ++ticks < WALK_OPENS) return;
      clearInterval(walkTimer);
      walkTimer = 0;
      if (open || !seen || host.offsetParent === null || document.querySelector('.modal')) return;
      const a = document.activeElement;
      if (a && a !== document.body && a.closest('input, textarea, select, [contenteditable="true"]') && !a.closest('.monaco-editor')) return;
      focusRow(selected);
    }, WALK_TICK);
  }
  const WALK_TICK = 80, WALK_OPENS = 25, WALK_GIVE_UP = 22500;

  const rowEl = id => (id ? host.querySelector(`.pa-row[data-id="${CSS.escape(id)}"]`) : null);
  const focusRow = id => { const el = rowEl(id); if (el) { el.querySelector('.tp-cr').focus({ preventScroll: true }); el.scrollIntoView({ block: 'nearest' }); } else host.focus({ preventScroll: true }); };

  // toggle is a row's click and Enter: it opens the row in place, and on the open row closes it.
  // Where the editor can draw a code comment it goes there (the comment flashes in the diff) and the
  // row stays compact; a maximized pane stays as it is and the row opens full. A comment on a
  // document also opens its passage in an editor tab, as O does (Z6-05); one on a capture only opens
  // in place: the click never takes the pane away (r21); its place, "On <doc>" and O go there (goTo).
  function toggle(id) {
    const opening = openId !== id, c = find(id);
    openId = opening ? id : '';
    selected = id;
    replying = '';
    const there = opening && !!c && !maxed();
    if (there && !c.kind && !c.gh && editorRoom()) inline.add(id); else if (c) inline.delete(id);
    render();
    focusRow(id);
    // a comment on the plan or a QA report also goes where O goes, its passage in an editor tab, as
    // one on code shows in the editor (Z6-05); Comments stays, its row open. A capture's, or any
    // while maximized, would take the pane: its row only opens (r21), its place and O go.
    if (there && c.kind === 'doc') goTo(id);
    if (there && !c.kind && !c.gh) seeInline(id);
  }
  // show is a code comment's way to its diff (a document's or a capture's is goTo)
  const show = id => { const c = find(id); return c ? CB.pane.reveal(() => openDraft(c)) : Promise.resolve(false); };

  // goTo is the explicit way to where a comment lives (its place, "On <doc>", O). Code shows in the
  // editor, flashed (seeInline). A document shows in the editor area at its passage, flashed, beside
  // Comments; a capture in the Artifacts pane where that sits in another slot. Neither ever takes
  // Comments' place unasked: where the pane it needs shares Comments' slot (a capture, or Comments
  // maximized), it opens over Comments with a "← Comments" back that restores the list, the open
  // row and the scroll.
  const targetOf = c => (c.kind === 'doc' && (c.doc || {}).role === 'plan' ? 'plan' : 'artifacts');
  const slotOfPane = id => (CB.rp && CB.rp.slots && typeof CB.rp.slots.slotOf === 'function' ? CB.rp.slots.slotOf(id) : 'right');
  function goTo(id) {
    const c = find(id);
    if (!c) return Promise.resolve(false);
    selected = id;
    if (c.gh) { if (c.file && !c.gh.missing && CB.prFeedback) return Promise.resolve(CB.prFeedback.show(ws(), c.gh.id)).then(() => true); window.open(c.gh.url, '_blank', 'noopener,noreferrer'); return Promise.resolve(true); }
    if (!c.kind) return seeInline(id);
    const target = targetOf(c), d = c.doc || {}, lines = { start: c.start || 1, end: c.end || c.start || 1 };
    if (!maxed() && c.kind === 'doc') {
      const api = target === 'plan' ? CB.plan : CB.artifacts;
      if (api && typeof api.openAt === 'function' && api.openAt(d.name, lines)) return Promise.resolve(true);
    }
    const over = slotOfPane(target) === slotOfPane('comments'), kept = over ? keepPlace(id) : null;
    return Promise.resolve(openDraft(c)).then(ok => { if (kept) backBar(target, kept, c); return ok; });
  }

  // keepPlace is what "← Comments" restores: the workspace, the row open, the list's scroll.
  const keepPlace = id => ({ path: ws(), id, open: openId, top: (host.querySelector('.cm-body') || {}).scrollTop || 0 });
  let bar = null;
  const dropBar = () => { if (bar) { bar.remove(); bar = null; } };
  function backBar(target, kept, c) {
    dropBar();
    const body = document.querySelector(`.rp-body[data-rp-pane="${CSS.escape(target)}"]`);
    if (!body || !body.parentElement) return;
    bar = document.createElement('div');
    bar.className = 'cm-back';
    bar.dataset.for = target;
    bar.innerHTML = `<button class="cm-back-btn" data-cm-back title="Back to the comments, as you left them">${CB.icon ? CB.icon('chevron-left', 12) : '‹'}<span>Comments</span></button><span class="cm-back-on">${escHtml(U.placeOf(c))}</span>`;
    bar.querySelector('[data-cm-back]').addEventListener('click', () => backTo(kept));
    bar.kept = kept;
    body.before(bar);
  }
  // Esc is the back too, from the pane it opened (or from nowhere, the row's focus gone with the list),
  // once whatever inside that pane wanted the Esc has passed on it
  document.addEventListener('keydown', e => {
    if (!bar || e.key !== 'Escape' || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
    const body = bar.nextElementSibling, t = e.target;
    if (!body || body.classList.contains('hidden') || document.querySelector('dialog[open]')) return;
    if (!(t === document.body || bar.contains(t) || body.contains(t) || host.contains(t))) return;
    e.preventDefault();
    backTo(bar.kept);
  });
  function backTo(kept) {
    dropBar();
    if (CB.panes) CB.panes.show('comments', 'back');
    if (ws() !== kept.path) return;
    openId = kept.open;
    selected = kept.id;
    shownHTML = '';
    render();
    const l = host.querySelector('.cm-body');
    if (l) l.scrollTop = kept.top;
    focusRow(kept.id);
  }
  // a section's head folded or unfolded is kept for the workspace, so the list draws it so again
  host.addEventListener('toggle', e => { const d = e.target; if (!d.matches || !d.matches('.cm-sec[data-sec]')) return; const s = shutOf(ws()); if (d.open) s.delete(d.dataset.sec); else s.add(d.dataset.sec); }, true);
  // the bar goes with the pane it came with: another pane in its slot, or Comments back
  if (CB.on) CB.on('pane', e => { if (bar && e && e.id !== bar.dataset.for && (e.id === 'comments' || slotOfPane(e.id) === slotOfPane(bar.dataset.for))) dropBar(); });

  // select picks a comment: its tab shows, its fold unfolds, the row is marked and, with open, it
  // shows where it lives (the review diff at its lines, the plan, the capture or the report).
  function select(id, { open = true } = {}) {
    const m = modelNow(), path = ws();
    if (!m) return;
    keepFolds();
    drawnFor = '';
    for (const [tab, folds] of Object.entries(m.folds)) for (const f of folds) if (f.items.some(c => c.id === id)) { tabs.set(path, tab); seenOf(path, tab)[f.id] = true; }
    selected = id;
    render();
    const row = rowEl(id);
    if (row) row.scrollIntoView({ block: 'nearest' });
    if (open) { const c = find(id); if (c && c.kind) goTo(id); else show(id); }
  }

  function setTab(tab) {
    const path = ws();
    if (!path || !tab) return false;
    tabs.set(path, tab);
    openId = ''; replying = '';
    render();
    const t = host.querySelector(`[data-cm-tab="${CSS.escape(tab)}"]`);
    if (t && host.contains(document.activeElement)) t.focus({ preventScroll: true });
    return true;
  }

  async function toggleOut(id) {
    const c = find(id);
    if (!c) return;
    try { await CB.reviews.update(ws(), id, { out: U.included(c) }); } catch (err) { CB.notify.fail({ text: `Cannot change the draft: ${err.message || err}` }); }
  }

  const change = (id, patch, what) => CB.reviews.update(ws(), id, patch).catch(err => CB.notify.fail({ text: `Cannot ${what}: ${err.message || err}` }));

  // discard deletes a draft with no question asked, its Undo (CB.notify) writing it again where it was
  // (CB.reviews.discard, the editor card's and the QA viewer's Discard too).
  async function discard(id) {
    const c = find(id);
    if (c) await CB.reviews.discard(ws(), c);
  }

  // reply adds words to a comment sent: a new draft at the same place, which goes with the next
  // round (or the next publish).
  async function sendReply(id, text) {
    const c = find(id), body = String(text || '').trim(), path = ws();
    if (!c || !body) return;
    try { await CB.reviews.add(path, U.replyFields(c, body)); } catch (err) { CB.notify.fail({ text: `Cannot add the reply: ${err.message || err}` }); return; }
    unsent.delete(id);
    replying = '';
    shownHTML = '';
    render();
    focusRow(id);
    toast(reviewerAt(path) ? 'Added as a draft: it publishes with your next review' : 'Added as a draft: it goes with the next round', 4000);
  }

  // act runs one of a row's actions (commentsutil.rowActs / rowMenu), from its button, its menu or its key.
  function act(what, id) {
    const c = find(id);
    if (!c || !what) return;
    selected = id;
    if (c.gh) { ghAct(what, c); return; }
    if (what === 'show') goTo(id);
    else if (what === 'ask') CB.reviews.askAgent({ workspace: ws(), file: c.file || '', from: c.start || 0, to: c.end || 0, side: c.side || 'new', question: c.body });
    else if (what === 'edit') openDraft(c, { edit: true });
    else if (what === 'reply') { openId = id; replying = id; shownHTML = ''; render(); }
    else if (what === 'resolve') change(id, { status: 'resolved' }, 'resolve the comment');
    else if (what === 'reopen') change(id, { status: 'open' }, 'reopen the comment');
    else if (what === 'out') toggleOut(id);
    else if (what === 'discard') discard(id);
    else if (what === 'move') outdatedAct('move', id, 0);
    else if (what === 'copy') { const t = U.linkOf(c); navigator.clipboard.writeText(t).then(() => toast(`Copied ${t}`, 3000), () => toast(t, 9000)); }
  }

  // ghAct is an action of a GitHub thread's row: the PRs pane's own writes (CB.prFeedback.write: Reply on
  // GitHub after its hold, Resolve, Unresolve), its place in the editor, the thread on GitHub.
  function ghAct(what, c) {
    const path = ws(), id = c.gh.id;
    if (what === 'show') goTo(c.id);
    else if (what === 'github') window.open(c.gh.url, '_blank', 'noopener,noreferrer');
    else if (what === 'reply') { openId = c.id; replying = c.id; shownHTML = ''; render(); }
    else if (what === 'resolve' || what === 'reopen') CB.prFeedback.write(path, id, what === 'resolve' ? prsutil.THREAD_RESOLVE : prsutil.THREAD_UNRESOLVE);
    else if (what === 'copy') navigator.clipboard.writeText(c.gh.url).then(() => toast(`Copied ${c.gh.url}`, 3000), () => toast(c.gh.url, 9000));
  }
  // ghReply posts a reply on GitHub from the row's box: after its hold, the box closes once it went;
  // undone or refused, the words stay.
  async function ghReply(c, text) {
    const body = String(text || '').trim();
    if (!body) return;
    unsent.set(c.id, String(text));
    const o = await CB.prFeedback.write(ws(), c.gh.id, prsutil.THREAD_REPLY, body);
    if (!o || !o.ok) return;
    unsent.delete(c.id);
    if (replying === c.id) { replying = ''; shownHTML = ''; render(); focusRow(c.id); }
  }

  // menuOf is a row's ⋯ and its right click (the same items, each with its key), and a round line's.
  function menuOf(el) {
    const m = modelNow(), path = ws();
    if (!m) return [];
    if (el.matches('.pa-row')) {
      const c = find(el.dataset.id);
      if (!c) return [];
      selected = c.id;
      return U.rowMenu(c, m.life(c)).map(x => (x === '-' ? '-' : x.why ? { label: x.label, kbd: x.key || undefined, disabled: true, desc: x.why, title: x.why } : { label: x.label, kbd: x.key || undefined, action: () => act(x.id, c.id) }));
    }
    const d = el.closest('.pa-rf'), id = d ? d.dataset.fold : '', n = +String(id).slice(1) || 0;
    const items = [{ label: d && d.open ? 'Fold' : 'Open', action: () => { d.open = !d.open; } }];
    if (/^r\d+$/.test(id) && n) {
      const f = m.folds.open.find(x => x.id === id);
      items.push({ label: `Open round ${n}`, action: () => openRound(n) }, { label: 'Diff after this round', action: () => { if (CB.roundView) CB.roundView.show(path, { from: n, to: 0 }); } });
      const notYet = R.sendNowWhy(((stateOf(path) || {}).rounds || []).find(x => x.n === n));
      if (f && f.queued) items.push('-', ...(m.reviewer ? [] : [{ label: 'Send now', disabled: !!notYet, title: notYet || undefined, action: () => CB.changes.sendNow(path, n) }]), { label: 'Edit', action: () => roundCall('rounds/unqueue', n) }, { label: 'Cancel round', action: () => cancelRound(n) });
    }
    return items;
  }

  const openRound = n => { if (CB.rounds && CB.rounds.open) CB.rounds.open(n, { from: 'comments' }); else if (CB.rounds) CB.rounds.show(n); };

  async function roundCall(path, round) {
    const res = await fetch('/api/reviews/' + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ workspace: ws(), round }) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) toast(data.error === 'not-queued' ? `Round ${round} is no longer queued` : `Cannot change round ${round}: ${data.error || res.statusText}`, 6000);
    else if (path === 'rounds/unqueue' && CB.changes && CB.changes.tookBack) CB.changes.tookBack(ws(), round); // Z7-02: its summary waits in Send round
    await load(ws()).catch(() => {});
    return res.ok;
  }

  // cancelRound cancels a queued round (POST /api/reviews/rounds/cancel), a hold (CB.notify) with no
  // question: its line leaves the list at once and comes back on Undo or a refusal; its comments are
  // resolved and do not go to the agent, and can be reopened.
  async function cancelRound(round) {
    const path = ws(), id = `${path}#r${round}`;
    if (cancelling.has(id)) return;
    cancelling.add(id);
    shownHTML = '';
    render();
    const o = await CB.notify.hold({ key: (stateOf(path) || {}).key || '', text: `Cancelling round ${round}`, failed: 'Not cancelled', done: `Cancelled round ${round}`, also: 'its comments are resolved; you can reopen them', undone: `round ${round} stays queued`,
      commit: { method: 'POST', url: '/api/reviews/rounds/cancel', body: { workspace: path, round } } });
    if (o.state === 'done') await load(path).catch(() => {});
    cancelling.delete(id);
    shownHTML = '';
    render();
  }

  async function outdatedAct(a, id, line) {
    const path = ws(), F = CB.reviewFlow, m = moves.get(id), to = line || (m && m.line) || 0;
    if (a === 'drop') { await F.dropDraft(path, id); return; }
    if ((a === 'move' || a === 'rewrite') && to > 0) await F.moveDraft(path, id, to);
    await load(path).catch(() => {});
    if (a === 'rewrite') openDraft(find(id), { edit: true });
  }

  function copyForChat() {
    const drafts = U.order(commentsOf(ws())).filter(U.included);
    const text = U.chatText(drafts, { title: `${plural(drafts.length, 'draft')} to look at` });
    navigator.clipboard.writeText(text).then(() => toast('Copied the drafts', 3000), () => toast(text, 9000));
  }

  host.addEventListener('click', e => {
    const tab = e.target.closest('[data-cm-tab]');
    if (tab) { setTab(tab.dataset.cmTab); return; }
    const actEl = e.target.closest('[data-act]'), a = actEl && actEl.dataset.act, q = e.target.closest('.cm-qa');
    if (a === 'sendnow' && q) { CB.changes.sendNow(ws(), +q.dataset.round); return; }
    if (a === 'unqueue' && q) { roundCall('rounds/unqueue', +q.dataset.round); return; }
    if (a === 'cancel' && q) { cancelRound(+q.dataset.round); return; }
    if (a === 'changes') { if (CB.panes) CB.panes.show('changes', 'comments'); return; }
    if (a === 'submit') { if (!actEl.disabled) CB.reviewFlow.openPublish(ws()); return; }
    if (a === 'update') { actEl.disabled = true; CB.reviewFlow.updateToLatest(ws()).finally(() => { shownHTML = ''; render(); }); return; }
    const mv = e.target.closest('.cm-move');
    if (mv && a) { e.stopPropagation(); outdatedAct(a, mv.dataset.id, +actEl.dataset.line || 0); return; }
    const sec = e.target.closest('[data-cm-sec]');
    if (sec) { e.preventDefault(); e.stopPropagation(); openSection(sec.dataset.cmSec, sec.dataset.cmFirst); return; }
    const place = e.target.closest('[data-cm-place]');
    if (place) { e.stopPropagation(); goTo(place.dataset.cmPlace); return; }
    const go = e.target.closest('[data-cm-go]');
    if (go) { e.stopPropagation(); const id = go.dataset.cmGo; if (id === openId) return; select(id, { open: false }); openId = ''; toggle(id); return; }
    const own = e.target.closest('[data-cm]'), row = own && own.closest('.pa-row');
    if (own && row) { e.stopPropagation(); act(own.dataset.cm, row.dataset.id); return; }
    const rp = e.target.closest('[data-pa="reply"]'), rrow = rp && rp.closest('.pa-row');
    if (rp && rrow) act('reply', rrow.dataset.id);
    if (e.target.closest('[data-pa="retry"]') && ws()) load(ws()).catch(() => {});
  });

  const rows = CB.pane.rows(host, {
    row: '.pa-row, .pa-rf > summary',
    // a row's place is a link to where the comment lives; the rest of the row opens it in place
    open: (el, e) => { if (!el.matches('.pa-row')) return; if (e && e.target && e.target.closest && e.target.closest('.tp-cr > .pa-pl')) goTo(el.dataset.id); else toggle(el.dataset.id); },
    close: () => {
      if (replying) { const id = replying; replying = ''; shownHTML = ''; render(); focusRow(id); return true; }
      if (!openId) return false;
      const id = openId;
      openId = '';
      render();
      focusRow(id);
      return true;
    },
    reach,
    select: el => { if (el.matches('.pa-row')) { selected = el.dataset.id; for (const x of host.querySelectorAll('.pa-row.sel')) x.classList.remove('sel'); el.classList.add('sel'); } },
    menu: menuOf,
    action: () => { const path = ws(), p = CB.shell.primary.current(path), item = CB.inventory && CB.inventory.get(path); if (!p || !item) return false; p.run(item); return true; },
    tab: dir => { const m = modelNow(); return !!m && setTab(P.tabStep(m.tabs.map(t => t.id), tabOf(ws(), m), dir)); },
  });

  host.addEventListener('input', e => {
    const id = e.target.matches('[data-pa="reply-field"]') && (e.target.closest('.pa-row') || {}).dataset?.id;
    if (id) { if (e.target.value.trim()) unsent.set(id, e.target.value); else unsent.delete(id); }
  });

  // The pane's own keys act on the row picked: E, R, X, Space, O, M and ⌫ (commentsutil.keyAct).
  // ⌘↵ in the reply box adds the reply; Enter alone is a new line.
  host.addEventListener('keydown', e => {
    if (e.target.matches('[data-pa="reply-field"]')) {
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault(); e.stopPropagation();
        const id = e.target.closest('.pa-row').dataset.id, c = find(id);
        if (c && c.gh) ghReply(c, e.target.value); else sendReply(id, e.target.value);
      }
      return;
    }
    if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || e.target.closest('input, textarea, select, a[href], summary, button:not([data-pa="row"])')) return;
    const at = e.target.closest('.pa-row'), id = at ? at.dataset.id : e.target === host ? (openId || selected) : '';
    const c = id && find(id), m = c && modelNow();
    if (!m) return;
    if (e.key === ' ' && m.life(c).tab !== 'drafts') return;
    const what = U.keyAct(e.key, c, m.life(c));
    if (!what) return;
    e.preventDefault();
    e.stopPropagation();
    act(what, id);
  }, true);

  if (CB.pane.scale) CB.pane.scale(host, () => render());
  if (CB.pane.tabsFit) CB.pane.tabsFit(host);
  if (CB.pane.tagsFit) CB.pane.tagsFit(host);
  let ctxWide = false;
  // shown again (its size goes from none to some), a pane marked stale while hidden draws
  if (typeof ResizeObserver === 'function') new ResizeObserver(() => { const w = host.getBoundingClientRect().width >= P.TIER.ctx; if (w !== ctxWide) { ctxWide = w; render(); } else if (stale) soon(); }).observe(host);
  // a long list draws again as it scrolls past the rows drawn, and as a folded round or section of it opens
  host.addEventListener('scroll', e => {
    if (!lastCut || !e.target.classList || !e.target.classList.contains('cm-body')) return;
    const b = e.target, a = Math.floor(b.scrollTop / rowH), z = Math.ceil((b.scrollTop + b.clientHeight) / rowH), edge = MARGIN >> 1;
    if ((a - edge < lastCut.from && lastCut.from > 0) || (z + edge > lastCut.to && lastCut.to < units)) soon();
  }, true);
  // (a fold drawn open says toggle too: only one drawn empty draws again)
  const drawnEmpty = d => (d.matches('.pa-rf') ? !(d.querySelector(':scope > .pa-rfb') || {}).firstChild : d.matches('.cm-sec') && d.children.length < 2);
  host.addEventListener('toggle', e => { if (lastCut && e.target.open && e.target.matches && drawnEmpty(e.target)) soon(); }, true);
  if (CB.pane.summary) CB.pane.summary('comments', () => { const m = modelNow(), st = stateOf(ws()); return m && st ? U.collapsedLine(m, RU.roundStats(st)[0]) : ''; });

  // Refresh, the round's options and the plain-text copy are in the slot head's ⋯: no key refreshes.
  if (CB.dock && CB.dock.headMenu) CB.dock.headMenu('comments', (at, layout) => {
    const path = ws();
    if (!path || typeof showMenu !== 'function') return false;
    const n = U.counts(commentsOf(path)), reviewer = reviewerAt(path), item = (label, action, title) => ({ html: `<span class="mcheck"></span><span>${escHtml(label)}</span>`, title, action });
    const offItem = (label, why) => ({ html: `<span class="mcheck"></span><span>${escHtml(label)}</span><span class="msub">${escHtml(why)}</span>`, title: why, disabled: true });
    showMenu(at, [item('Refresh', () => load(path).catch(err => CB.notify.fail({ text: `Cannot read the comments: ${err.message || err}` })), 'Read the comments again'),
      ...(reviewer ? [] : [n.total ? item(R.roundOpener(R.nextRound(stateOf(path)).n, sendIn(path).all), () => CB.changes.submitDialog(path), `The round's verdict, scope (${plural(repoCount() || 1, 'repo')} and kinds) and summary, before it goes`)
        : offItem(`Send round ${R.nextRound(stateOf(path)).n}…`, 'No comments to send yet')]),
      n.in ? item('Copy drafts as text', copyForChat, 'Copies the drafts going, one line each') : offItem('Copy drafts as text', 'No drafts going'), 'sep', ...layout]);
    return true;
  });

  CB.panes.register({
    id: 'comments', slot: 'right', title: 'Comments', icon: 'comment', order: 10, group: 'review', el: host,
    offered: () => !!ws(),
    count: () => U.badge(commentsOf(ws())),
  });
  CB.rpTabs.comments = { ...(CB.rpTabs.comments || {}), show: () => { if (stale) render(); } };

  // sendIn is what Send round of a workspace carries (commentsutil.sendOf): the drafts going, and
  // with them the open comments of earlier rounds, which the server sends again (reviewutil.
  // submitPlan's open); before its review is read, as its ticket's summary counts them, so the
  // header, the hover card and ⌘J offer the one Send round whether or not it was opened (Z4-22).
  const summaryOf = path => { const it = path && CB.inventory ? CB.inventory.get(path) : null; return (it && it.ticket && it.ticket.review) || null; };
  const sendIn = path => U.sendOf(stateOf(path), summaryOf(path));
  // the header chip counts what Send round carries (chiputil reads item.draftsGoing)
  if (CB.inventory && CB.inventory.addEnricher) CB.inventory.addEnricher('drafts-going', it => { const g = it && it.path && !reviewerAt(it.path) ? sendIn(it.path) : null; if (g) it.draftsGoing = { all: g.all, again: g.again, out: g.out }; });
  const publishable = path => U.counts(commentsOf(path)).publishable;
  const pathOf = (item, ctx) => (item && item.path) || (ctx && ctx.path) || '';

  CB.shell.primary.register({
    id: 'send-round', order: 40,
    applies: (item, ctx) => { const p = pathOf(item, ctx), g = p && !reviewerAt(p) ? sendIn(p) : null; return !!g && g.in > 0; },
    // with no session running, the send starts or resumes one with the round (Z7-03)
    label: item => { const g = sendIn(item.path); return steputil.sessionGone(item) ? `${R.START_LABEL} round ${g.n} · ${g.all}` : U.sendLabel(g.n, g.all, g.again); },
    consequence: item => { const g = sendIn(item.path); return steputil.sessionGone(item) ? U.startConsequence(g.n, g.all) : U.sendConsequence(g.n, g.all, g.again); },
    next: item => `You: send round ${sendIn(item.path).n}`,
    run: item => CB.changes.sendRound(item.path),
  });
  CB.shell.primary.register({
    id: 'publish', order: 40,
    applies: (item, ctx) => { const p = pathOf(item, ctx); return reviewerAt(p) && publishable(p) > 0; },
    label: item => U.publishLabel(publishable(item.path)),
    consequence: item => U.publishConsequence(publishable(item.path)),
    next: item => { const n = publishable(item.path); return `You: review ${plural(n, 'draft')}, then submit`; },
    run: item => CB.reviewFlow.openPublish(item.path),
  });

  // Staleness: the agent's drafts land on the server with no change of a file, so the pane reads them
  // when it shows and, while it shows or a review space is open, every few seconds.
  const DRAFTS_EVERY = 5000;
  const watching = () => { const path = ws(); return !!path && !document.hidden && ((CB.panes && CB.panes.active('right') === 'comments') || reviewerAt(path)); };
  const readDrafts = () => { if (watching()) load(ws(), { maxAge: DRAFTS_EVERY - 1000 }).catch(() => {}); };
  setInterval(readDrafts, DRAFTS_EVERY);
  CB.on('pane', readDrafts);
  CB.on('pane', e => { if (stale && (!e || !e.id || e.id === 'comments')) soon(); });
  CB.on('workspace', readDrafts);
  // a round's state follows the agent's (working, stopped, answered), as the chip's does
  const followSig = () => { if (stale || readSig() !== drawnSig) soon(); };
  CB.on('inventory', followSig);
  CB.on('workspace', followSig);

  let shownSig = '';
  CB.on('reviews', e => {
    const sig = JSON.stringify(U.counts(commentsOf(ws())));
    // a change of the review read draws at once where the pane shows (what reads the list after a
    // load finds it drawn); hidden, it marks the pane stale
    if (!e || !e.workspace || e.workspace === ws()) render();
    if (CB.panes) CB.panes.refresh();
    if (sig !== shownSig) { shownSig = sig; CB.emit('primary', { id: 'send-round' }); if (CB.inventory && CB.inventory.refresh) CB.inventory.refresh(); }
  });
  CB.on('project', () => { selected = ''; shownHTML = ''; soon(); });
  // the reviewers' threads read again, or a write to one began or ended: the list follows
  CB.on('pr-feedback', e => { if (!e || !e.workspace || e.workspace === ws()) soon(); });
  CB.on('pr-thread', e => { if (!e || !e.workspace || e.workspace === ws()) { shownHTML = ''; soon(); } });
  // a pane maximized or restored covers the editor or gives it back: the open row's shape follows
  CB.on('pane-max', () => soon());

  const showPane = () => { CB.panes.show('comments', 'palette'); host.focus({ preventScroll: true }); };
  if (CB.palette) {
    CB.palette.register({
      id: 'comments.slack', title: 'Copy drafts as text', subtitle: 'The drafts going, one line each', icon: 'changes',
      keywords: ['comments', 'drafts', 'slack', 'copy'], when: () => U.counts(commentsOf(ws())).in > 0, run: copyForChat,
    });
  }
  if (Array.isArray(CB.help)) {
    CB.help.push(['J / K', 'Comments pane: the next / previous comment or round line']);
    CB.help.push(['Enter', 'Comments pane: go to the comment picked where it lives (the diff, the plan, the capture) and open it in place; Esc closes it']);
    CB.help.push(['O', 'Comments pane: go to the comment picked again']);
    CB.help.push(['E / R / X', 'Comments pane: edit the draft picked · reply to a comment sent · resolve it']);
    CB.help.push(['Space / ⌫', 'Comments pane: leave the draft picked out of the round, or put it back · discard it (Undo in the toast)']);
  }

  CB.commentsPane = { render, select, selected: () => selected, opened: () => openId, toggle, tab: setTab, act, show: showPane };
})();
