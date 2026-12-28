'use strict';
// askspace.js: the ask spaces (askspace.go), workspaces to ask questions in: a PR space at a pull
// request's head, compared with its base, and the main space at the latest main of the repos
// picked. CB.askSpace.openPR(url) confirms a pull request (its repo, title and base, looked up with
// GET /api/askspaces/pr; without url, a link field comes first) and openMain() picks the repos, both
// in dialogs styled as Start Ticket Session; Start makes the space (POST /api/askspaces), or brings
// the one there up to date, then opens its tab in the agent layout (app.js, once CB.ws.markAsk
// marked it), a new PR space with a new chat whose first question names the PR (CB.agent.newChat).
// cleanUp(path) removes a space's worktrees and folder (POST /api/askspaces/remove), Force asked for
// what that would lose. A PR space's Changes view, review tabs and agent compare with its fork from
// its base, the server's Default for it (askspace.go): opening the space drops a base picked for
// its project before (base.<project>). ask() is Ask a question, the dashboard header's: a question
// asked in the main space, a ticket's workspace or a PR space, in a new question's chat that reads
// and explains only (agent.go's kind question), and the questions asked lately to open again or to
// tour as a walkthrough of their code. openReview({key, urls}) opens a ticket's review space, a
// worktree per pull request each compared with its own fork (reviewspace.go), in a dialog of the
// ticket's key and the PRs' links, whose Run reviewer when it opens (on unless unticked) starts the
// reviewer once the space shows; startReview({key, urls}) makes it without the dialog;
// runReviewer(path) starts its reviewer, claude in a terminal at the space's root
// on the review_prs operation's message.

(() => {
  const u = askspaceutil;
  // What Ask a question keeps for next time: where it reads, the repos and the ticket picked, the
  // agent, model and effort, and the question not asked yet.
  const ASK_WHERE = 'ask.where', ASK_REPOS = 'ask.repos', ASK_TICKET = 'ask.ticket', ASK_RUN = 'ask.run', ASK_DRAFT = 'ask.draft';
  const DRAFT_DELAY = 300; // ms after typing that the question not asked yet is kept
  // the images of the question Ask a question asked last that no chat took, back in its tray when it
  // opens again, as its text is (ask.draft)
  let unasked = [];
  // the right strip's Walkthrough: a path between two stops
  const ICON_WALK = '<svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><circle cx="3.5" cy="12.5" r="1.8" fill="none" stroke="currentColor" stroke-width="1.2"/>' +
    '<circle cx="12.5" cy="3.5" r="1.8" fill="none" stroke="currentColor" stroke-width="1.2"/><path d="M5.2 12.5h4.3a2.5 2.5 0 000-5h-3a2.5 2.5 0 010-5h4.3" fill="none" stroke="currentColor" stroke-width="1.2"/></svg>';

  const list = v => (Array.isArray(v) ? v : []);
  const tilde = p => String(p || '').replace(/^\/(Users|home)\/[^/]+/, '~');
  const ws = () => CB.ws || null;
  const space = path => { const w = ws(); return w && typeof w.askSpace === 'function' ? w.askSpace(path) : null; };

  // request sends a request, JSON when body is given: {ok, status, json, text}, also when the network
  // fails; a 401 goes to the login page as api() does.
  async function request(method, path, body) {
    try {
      const res = await fetch('/api/' + path, body === undefined ? { method } : { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      if (res.status === 401) { location.href = '/login.html' + location.hash; return { ok: false, status: 401, json: null, text: 'unauthorized' }; }
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch { /* a plain message */ }
      return { ok: res.ok, status: res.status, json, text: text.trim() || res.statusText };
    } catch (err) {
      return { ok: false, status: 0, json: null, text: err.message };
    }
  }
  const said = r => (r.status === 404 && !r.json ? 'Ask spaces need the terminals, which are off here' : (r.json && r.json.error) || r.text || 'no answer');

  // dialog shows a modal of Start Ticket Session's look (.modal, .form, .dash-new) holding html, which
  // ends with its buttons (.row-btns, Cancel among them), a status line and an error line above them:
  // Esc and a click outside close it unless busy() says it is at work. It answers {m, close,
  // status(text), error(text)}.
  function dialog(cls, label, html, busy) {
    document.querySelector('.modal.as-dialog')?.remove();
    const back = $('#modalBack'), opener = document.activeElement;
    const m = document.createElement('div');
    m.className = 'modal dash-new as-dialog ' + cls;
    m.setAttribute('data-own-keys', '');
    m.setAttribute('role', 'dialog');
    m.setAttribute('aria-modal', 'true');
    m.setAttribute('aria-labelledby', label);
    m.innerHTML = `<div class="form">${html}</div>`;
    $('.row-btns', m).insertAdjacentHTML('beforebegin', '<div class="as-status hidden" aria-live="polite"><span class="ld-spin"></span><span class="as-status-text"></span></div><div class="err" role="alert"></div>');
    document.body.appendChild(m);
    back.classList.remove('hidden');
    const close = giveBack => {
      m.remove();
      if (document.querySelector('.modal')) return;
      back.classList.add('hidden');
      back.onclick = null;
      if (giveBack && opener && opener.isConnected) opener.focus({ preventScroll: true });
    };
    const dismiss = () => { if (!busy()) close(true); };
    back.onclick = dismiss;
    m.addEventListener('keydown', e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); dismiss(); } });
    $('.cancel', m).onclick = dismiss;
    const st = $('.as-status', m), err = $('.err', m);
    return {
      m, close,
      status(text) { st.classList.toggle('hidden', !text); $('.as-status-text', st).textContent = text || ''; },
      error(text) { err.textContent = text || ''; },
    };
  }

  // ---- a dialog's open, as a job (openjob.go, the kind space.open)

  const OPEN_JOB = 'space.open';

  // startJob posts a dialog's open as a job: once the server takes it (202, or the job making the same
  // space already) the dialog becomes the job's view (watchOpen); a refusal stays in the form. It
  // answers whether the job was taken. One that joined the job already running says so.
  async function startJob(d, body, base) {
    const r = await request('POST', 'askspaces', { ...body, job: true });
    const job = r.ok && r.json && r.json.job;
    if (!job || !CB.jobs) { d.error(said(r)); return false; }
    CB.jobs.started(job);
    watchOpen(d, job, base);
    if (r.json.joined) {
      const note = document.createElement('div'), body = d.m.querySelector('.jb-job');
      note.className = 'wm-hint as-joined';
      note.textContent = 'It was running already: this is that run, not a second one.';
      body.parentNode.insertBefore(note, body);
    }
    return true;
  }

  // watchOpen makes an open's dialog d its job's view (CB.jobs.watch, bg-work 3.1): the line and Run in
  // background, focused; ended, what it made with Open workspace and Done, or why not with Close and
  // Try again. Open shows the space as a start did (follow), with its reviewer's terminal where the
  // job started one; nothing opens by itself.
  function watchOpen(d, record, base) {
    for (const x of d.m.querySelectorAll('.form > :not(h2):not(.wm-hd):not(.row-btns)')) x.remove();
    CB.jobs.watch(d.m, record, { close: () => d.close(true), base, open: r => openResult(r) });
    const b = d.m.querySelector('.row-btns .btn.ok');
    if (b) b.focus({ preventScroll: true });
  }

  async function openResult(r) {
    const a = r && r.job && r.job.result, term = r && r.go && r.go.args && r.go.args.terminal;
    if (!a || !a.path) return;
    await follow(a);
    if (term && CB.term && typeof CB.term.show === 'function') await CB.term.show(term, { workspace: a.path });
  }

  // showOpen brings an open's dialog back as it stands: from the bell, or Open on its record.
  function showOpen(record) {
    const d = dialog('as-job', 'asJobHead', '<h2 id="asJobHead">Open workspace</h2><div class="row-btns"><button type="button" class="btn cancel">Close</button></div>', () => false);
    watchOpen(d, record, 'Open workspace');
  }
  if (CB.jobs) CB.jobs.kind(OPEN_JOB, { dialog: r => showOpen(r), land: r => openResult(r) });

  // ---- the PR space

  // openPR shows the dialog that opens a pull request's space: its link (url, else typed in), and once
  // looked up its repo and clone, title and state, base, and its space, made or brought up to date by
  // Start.
  function openPR(url = '') {
    let looked = null, busy = false, seq = 0; // busy while Start runs; a lookup only reads, and Esc drops it
    const d = dialog('as-pr', 'asPRHead', `<h2 id="asPRHead">Open PR workspace</h2>
      <label for="asLink">Pull request</label>
      <div class="as-link-row"><input id="asLink" class="as-link" spellcheck="false" autocomplete="off" placeholder="https://github.com/OWNER/REPO/pull/N"><button type="button" class="btn as-look">Look up</button></div>
      <div class="as-facts hidden"></div>
      <div class="dn-hint as-plan">A worktree of your clone at the PR's head, compared with its base, so that the Changes view and a walkthrough show its diff, beside an agent that answers questions about it.</div>
      <div class="row-btns"><button type="button" class="btn cancel">Cancel</button><button type="button" class="btn primary ok" disabled>Start</button></div>`, () => busy);
    const [link, look, facts, plan, ok] = ['.as-link', '.as-look', '.as-facts', '.as-plan', '.ok'].map(s => $(s, d.m));

    function show(l) {
      looked = l;
      const kept = l && l.exists && l.kept;
      facts.classList.toggle('hidden', !l);
      ok.disabled = !l;
      if (!l) return;
      const row = (k, v) => `<span class="as-k">${k}</span><span class="as-v">${v}</span>`;
      facts.innerHTML = row('Repo', `${esc(l.repo)} <span class="dn-sub">${esc(tilde(l.clone))}</span>`)
        + row('PR', `#${esc(String(l.number))} ${esc(l.title || '')}${l.state && l.state !== 'OPEN' ? ` <span class="as-state">${esc(l.state.toLowerCase())}</span>` : ''}`)
        + row('Base', `${esc(l.base.replace(/^origin\//, ''))} <span class="dn-sub">compared with ${esc(l.base)}</span>`)
        + row('Workspace', `<code>${esc(tilde(l.worktree))}</code>${l.exists ? ` <span class="dn-sub${kept ? ' dn-warn' : ''}">${kept ? 'there, ' + esc(l.kept) : 'there'}</span>` : ''}`);
      plan.textContent = u.lookupText(l);
      ok.textContent = l.exists ? 'Open' : 'Start';
    }

    async function lookUp() {
      const n = u.normalize(link.value);
      d.error('');
      if (!n) { show(null); d.error(u.prRequest(link.value).message); link.focus(); return; }
      link.value = n;
      const mine = ++seq;
      look.disabled = true;
      d.status(`Asking GitHub about ${u.target(n).ref}…`);
      const r = await request('GET', 'askspaces/pr?' + new URLSearchParams({ url: n }));
      if (mine !== seq || !d.m.isConnected) return;
      look.disabled = false;
      d.status('');
      if (!r.ok || !r.json) { show(null); d.error(said(r)); return; }
      show(r.json);
      ok.focus();
    }

    async function start() {
      if (busy || d.m.dataset.job) return;
      if (!looked || looked.url !== u.normalize(link.value)) { lookUp(); return; }
      busy = true;
      ok.disabled = look.disabled = true;
      d.error('');
      const took = await startJob(d, { kind: u.PR, url: looked.url }, 'Open PR workspace');
      busy = false;
      if (!took) ok.disabled = look.disabled = false;
    }

    link.addEventListener('input', () => { if (looked && u.normalize(link.value) !== looked.url) show(null); });
    link.addEventListener('keydown', e => { if (e.key === 'Enter' && !d.m.dataset.job) { e.preventDefault(); if (looked && looked.url === u.normalize(link.value)) start(); else lookUp(); } });
    look.onclick = lookUp;
    ok.onclick = start;
    link.value = String(url || '');
    link.focus();
    if (link.value) lookUp();
  }

  // ---- the main space

  // openMain shows the dialog that opens the main space: the clones (u.clonesUnder), all checked,
  // those the space holds already said so.
  async function openMain() {
    let busy = false;
    const d = dialog('as-main', 'asMainHead', `<h2 id="asMainHead">Open main workspace</h2>
      <div class="dn-hint">A worktree of each repo at its freshly fetched origin/main in <code>${esc(u.mainFolder())}</code>, beside an agent that answers how the code works. Those there already are brought up to date while clean.</div>
      <label id="asReposHead">Repos <span class="dn-sub"><button type="button" class="as-pick" data-pick="all">All</button> · <button type="button" class="as-pick" data-pick="none">None</button></span></label>
      <div class="cw-repos as-repos" data-wm-fit="grid" role="group" aria-labelledby="asReposHead"><div class="dn-hint"><span class="ld-spin"></span>Looking for the clones${esc(u.clonesUnder())}…</div></div>
      <div class="row-btns"><button type="button" class="btn cancel">Cancel</button><button type="button" class="btn primary ok" disabled>Start</button></div>`, () => busy);
    const [box, ok] = ['.as-repos', '.ok'].map(s => $(s, d.m));
    const picked = () => [...box.querySelectorAll('input:checked')].map(b => b.value);

    async function start() {
      if (busy || d.m.dataset.job) return;
      const req = u.mainRequest(picked());
      if (req.message) { d.error(req.message); return; }
      busy = true;
      ok.disabled = true;
      d.error('');
      const took = await startJob(d, req.body, 'Open workspace');
      busy = false;
      if (!took) ok.disabled = false;
    }

    d.m.querySelectorAll('.as-pick').forEach(b => { b.onclick = () => { for (const c of box.querySelectorAll('input')) c.checked = b.dataset.pick === 'all'; }; });
    d.m.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.tagName !== 'BUTTON' && !d.m.dataset.job) { e.preventDefault(); start(); } });
    ok.onclick = start;
    const [repos, spaces] = await Promise.all([request('GET', 'askspaces/repos'), request('GET', 'askspaces')]);
    if (!d.m.isConnected) return;
    if (!repos.ok || !repos.json) { box.innerHTML = `<div class="dn-hint dn-warn">Cannot list the clones${esc(u.clonesUnder())}: ${esc(said(repos))}</div>`; return; }
    const main = list(spaces.json).find(s => s && s.kind === u.MAIN);
    const choices = u.repoChoices(repos.json.repos, main);
    box.innerHTML = choices.length
      ? choices.map(c => `<label class="ds-check"><input type="checkbox" value="${esc(c.name)}"${c.on ? ' checked' : ''}><span>${esc(c.name)}${c.there ? ' <span class="dn-sub">there</span>' : ''}</span></label>`).join('')
      : `<div class="dn-hint">${esc(u.noClonesText())}</div>`;
    ok.disabled = !choices.length;
    ok.focus();
  }

  // ---- the review space

  // openReview shows the dialog that opens a ticket's review space: its key and its pull requests'
  // links (prefilled from key and urls), what Start does, Run reviewer when it opens (ticked), then
  // Start, as startReview does, which with the box ticked starts the reviewer once the space shows.
  async function openReview({ key = '', urls = [] } = {}) {
    let busy = false, held = new Set();
    const d = dialog('as-review', 'asReviewHead', `<h2 id="asReviewHead">Open review workspace</h2>
      <div class="dn-hint">A worktree of each of a ticket's pull requests at its head, each compared with its own base, beside an agent that answers questions about them. Run Reviewer, here, in its tab's menu or on the Board's Review mode, has Claude review them.</div>
      <label for="asReviewKey">Ticket</label>
      <input id="asReviewKey" class="as-review-key" spellcheck="false" autocomplete="off" placeholder="ABC-12">
      <label for="asReviewLinks">Pull requests <span class="dn-sub">one link to a line, ${u.LIMITS.prs} at most</span></label>
      <textarea id="asReviewLinks" class="as-review-links" rows="5" spellcheck="false" placeholder="https://github.com/OWNER/REPO/pull/N"></textarea>
      <div class="dn-hint as-plan" aria-live="polite"></div>
      <label class="ds-check as-run" title="Claude reviews the PRs in a terminal at the space's root (${esc(wbprofile.opLabel('reviewPrs'))}) once the space shows"><input type="checkbox" class="as-review-run" checked><span>Run reviewer when it opens</span></label>
      <div class="row-btns"><button type="button" class="btn cancel">Cancel</button><button type="button" class="btn primary ok">Start</button></div>`, () => busy);
    const [keyIn, links, plan, run, ok] = ['.as-review-key', '.as-review-links', '.as-plan', '.as-review-run', '.ok'].map(x => $(x, d.m));
    const req = () => u.reviewRequest({ key: keyIn.value, urls: links.value });
    const update = () => { const r = req(); plan.textContent = u.reviewPlan(r, !!(r.body && held.has(u.reviewName(r.body.key)))); };

    async function start() {
      if (busy || d.m.dataset.job) return;
      const r = req();
      if (r.message) { d.error(r.message); return; }
      busy = true;
      ok.disabled = true;
      d.error('');
      const size = CB.term && typeof CB.term.size === 'function' ? CB.term.size() : {};
      const took = await startJob(d, { ...r.body, run: run.checked, cols: size.cols || 0, rows: size.rows || 0 }, 'Open review workspace');
      busy = false;
      if (!took) ok.disabled = false;
    }

    keyIn.value = String(key || '');
    links.value = list(urls).join('\n');
    for (const x of [keyIn, links]) x.addEventListener('input', () => { d.error(''); update(); });
    d.m.addEventListener('keydown', e => {
      if (e.key !== 'Enter' || e.isComposing || d.m.dataset.job || e.target.tagName === 'BUTTON' || (e.target === links && !e.metaKey && !e.ctrlKey)) return;
      e.preventDefault();
      start();
    });
    ok.onclick = start;
    update();
    (keyIn.value ? links : keyIn).focus();
    const spaces = await request('GET', 'askspaces');
    if (!d.m.isConnected) return;
    held = new Set(list(spaces.json).filter(x => x && x.kind === u.REVIEW).map(x => u.spaceOf(x).name));
    update();
  }

  // startReview makes or refreshes the review space of ticket key with the pull requests urls, without
  // a dialog, then shows it as a start does; guidance, optional, the space keeps for its reviewer. It answers
  // the space as POST /api/askspaces does, or null once a toast said why it could not.
  // onError, when given, takes why instead of the toast: the dialog that asked says it in place.
  async function startReview({ key = '', urls = [], guidance = '', chat = true, onError = null } = {}) {
    const r = u.reviewRequest({ key, urls, guidance });
    const fail = (why, text) => { if (onError) onError(why); else toast(text, 8000); return null; };
    if (r.message) return fail(r.message, r.message);
    if (!onError) toast(`Fetching ${r.body.urls.length === 1 ? 'the pull request' : r.body.urls.length + ' pull requests'} of ${r.body.key} into its review space…`);
    const res = await request('POST', 'askspaces', r.body);
    if (!res.ok || !res.json) return fail(said(res), `Cannot open ${r.body.key}'s review space: ${said(res)}`);
    await follow(res.json, { chat });
    return res.json;
  }

  // runReviewer starts the reviewer of the review space at path, a Claude session at its root on the
  // review_prs operation's message (POST /api/askspaces/review/run), and shows its terminal.
  async function runReviewer(path) {
    const s = space(path);
    if (!s || s.kind !== u.REVIEW) { toast(`${tilde(path)} is no review space`); return null; }
    const size = CB.term && typeof CB.term.size === 'function' ? CB.term.size() : {};
    const r = await request('POST', 'askspaces/review/run', { path, cols: size.cols || 0, rows: size.rows || 0 });
    if (!r.ok || !r.json || !r.json.name) { CB.notify.fail({ text: `Cannot run the reviewer: ${said(r)}` }); return null; }
    if (CB.term && typeof CB.term.show === 'function') await CB.term.show(r.json.name, { workspace: path });
    // the reviewer works at the bottom, under the diff it drafts on (FR02): never a full-screen terminal
    if (CB.panes && CB.panes.maximized('bottom')) CB.panes.maximize('bottom', false);
    return r.json.name;
  }

  // ---- after a start

  // follow shows the space a start made or brought up to date (show); a new PR space gets a new chat
  // asking about the PR; a review space lands on its first changed file instead (landReview). A toast says what
  // became of its worktrees.
  async function follow(a, { chat = true } = {}) {
    await show(a);
    if (a.kind === u.REVIEW) landReview(a.path);
    else if (a.new && chat) startChat(a);
    toast(u.outcomeText(a), 7000);
  }

  // show shows a space a start made or brought up to date: marked an ask space, so that its tab opens
  // in the agent layout, a PR space's or a review space's Changes view back on its Default base, then
  // its tab.
  async function show(a) {
    const w = ws();
    if (w && typeof w.markAsk === 'function') w.markAsk(a.path, a);
    try { await loadProjects(); } catch { /* its tab waits for the next reload */ }
    const p = S.projects.find(x => x.path === a.path);
    if (p && (a.kind === u.PR || a.kind === u.REVIEW)) defaultBase(p.id);
    if (w) await w.open(a.path);
  }

  // landReview lands a new review space on its code (a3-56): Changes with the first changed file in
  // the review diff and the PRs beside it (reviewflow.showRequest). No agent chat starts and no pane
  // is maximized. Start review, in the header, runs the reviewer; Review myself, no agent runs none.
  function landReview(path) {
    const P = CB.panes;
    if (!P) return;
    if (CB.reviewFlow && CB.reviewFlow.showRequest) { CB.reviewFlow.showRequest(path); return; }
    if (P.maximized('bottom')) P.maximize('bottom', false);
    P.show('prs');
  }

  // startChat starts a new space's chat beside it, the panel maximized: a PR space's first question
  // names the PR, a review space's its PRs; the main space's waits for the user's.
  function startChat(a) {
    if (!CB.agent || typeof CB.agent.newChat !== 'function') return;
    try {
      CB.agent.newChat({ scope: a.path, ask: a.kind === u.PR ? u.prNote(a) : a.kind === u.REVIEW ? u.reviewNote(a) : '', maximize: true });
    } catch (err) {
      console.error(err);
    }
    if (CB.rp && typeof CB.rp.maximize === 'function') CB.rp.maximize(true);
  }

  // defaultBase puts project pid's Changes view back on the Default base, which for a PR space is its
  // fork from its base, as picking Default from the base menu does: a base picked before, for an
  // earlier space of its name too, is forgotten, and the project shown now loads its changes again.
  function defaultBase(pid) {
    if (!pid || typeof store !== 'object') return;
    if (store.get('base.' + pid, '') !== '') store.set('base.' + pid, '');
    if (S.pid !== pid || S.base === '') return;
    S.base = '';
    if (typeof loadChanges === 'function') loadChanges();
  }

  // ---- Ask a question

  // ask shows Ask a question, the dialog of the dashboard header's Ask a question (A): the question,
  // which takes images pasted or dropped as the Agent tab's composer does (CB.attach's tray), its
  // unsent text kept (ask.draft); where it reads the code (askspaceutil.wheres): origin/main in the
  // main space, with the repos picked, All or those kept (ask.repos), a ticket's workspace as it is
  // (ask.ticket), or a pull request's space while GitHub is on; the agent, model and effort of its
  // chat, as the Agent tab picks them (ask.run); what Ask does (askspaceutil.askPlan); and the
  // questions asked lately (GET /api/agent/sessions?kind=question), to open again or to tour as a
  // walkthrough, not while Ask works. Ask makes or refreshes the space (POST /api/askspaces; nothing
  // for a ticket's workspace), shows it beside its agent, the panel maximized, and asks the question
  // in a new chat of kind question (CB.agent.newChat), which reads and explains only; the question
  // stays the dialog's until the chat took it.
  async function ask({ question = '' } = {}) {
    const wheres = u.wheres();
    let busy = false, where = store.get(ASK_WHERE, u.MAIN), clones = [], held = [], recent = [], draftTimer = 0;
    if (!wheres.includes(where)) where = u.MAIN;
    const run = wtutil.runOf(store.get(ASK_RUN, null) || { agent: store.get('agent.agent', 'claude') });
    const board = CB.dash && typeof CB.dash.data === 'function' ? CB.dash.data() : null, tickets = u.ticketSpaces(board);
    let defaults = wtutil.modelDefaults(null);
    const d = dialog('as-ask', 'aqHead', `<h2 id="aqHead">Ask a question</h2>
      <div class="dn-hint">Learn how code works: an agent reads the code and answers with links to it, changing nothing. An answer can become a walkthrough of its code.</div>
      <label for="aqText">Question</label>
      <div class="aq-box"><div class="aq-imgs" aria-label="Images that go with the question"></div>
        <textarea id="aqText" class="aq-text" rows="4" spellcheck="false" placeholder="How does … work? Paste or drop images to show what you mean"></textarea></div>
      <label id="aqWhereHead">Read</label>
      <div class="dn-mode aq-where" role="radiogroup" aria-labelledby="aqWhereHead">
        <button type="button" role="radio" data-where="${u.MAIN}" title="The main space: a worktree of each repo picked, at its freshly fetched origin/main">origin/main</button>
        <button type="button" role="radio" data-where="${u.TICKET}" title="A ticket's workspace as it is: its branches, with what they hold now">A ticket's workspace</button>
        ${wheres.includes(u.PR) ? `<button type="button" role="radio" data-where="${u.PR}" title="A pull request's space, at the PR's head">A pull request</button>` : ''}</div>
      <div class="dn-part" data-part="${u.MAIN}"><label id="aqReposHead">Repos <span class="dn-sub">the main clones${esc(u.clonesUnder())}</span></label>
        <div class="cw-repos aq-repos" data-wm-fit="grid" role="group" aria-labelledby="aqReposHead"><div class="dn-hint"><span class="ld-spin"></span>Looking for the clones${esc(u.clonesUnder())}…</div></div></div>
      <div class="dn-part" data-part="${u.TICKET}"><label for="aqTicket">Ticket <span class="dn-sub">its workspace's branches, read as they are</span></label><select id="aqTicket" class="aq-ticket"></select></div>
      <div class="dn-part" data-part="${u.PR}"><label for="aqPR">Pull request <span class="dn-sub">read at its head, in its PR space</span></label>
        <input id="aqPR" class="aq-pr" spellcheck="false" autocomplete="off" placeholder="https://github.com/OWNER/REPO/pull/N"></div>
      <div class="aq-run">
        <div class="dn-field"><label for="aqAgent">Agent</label><select id="aqAgent" class="aq-agent">${agentutil.AGENTS.map(a => `<option value="${a}">${esc(agentutil.agentLabel(a))}</option>`).join('')}</select></div>
        <div class="dn-field"><label for="aqModel">Model</label><input id="aqModel" class="aq-model" spellcheck="false" autocomplete="off" list="aqModels"><datalist id="aqModels"></datalist></div>
        <div class="dn-field"><label for="aqEffort">Effort</label><select id="aqEffort" class="aq-effort"></select></div></div>
      <div class="dn-hint aq-plan" aria-live="polite"></div>
      <div class="aq-recent hidden"><label id="aqRecentHead">Recent questions</label><div class="aq-qs" role="list" aria-labelledby="aqRecentHead"></div></div>
      <div class="row-btns"><button type="button" class="btn cancel">Cancel</button><button type="button" class="btn primary ok">Ask</button></div>`, () => busy);
    const [box, whereBox, repoBox, ticketSel, prIn, agentSel, modelIn, modelList, effortSel, plan, recentBox, ok] =
      ['.aq-text', '.aq-where', '.aq-repos', '.aq-ticket', '.aq-pr', '.aq-agent', '.aq-model', '#aqModels', '.aq-effort', '.aq-plan', '.aq-recent', '.ok'].map(s => $(s, d.m));
    const picked = () => [...repoBox.querySelectorAll('input:not([data-all]):checked')].map(b => b.value);
    const ticketOf = () => tickets.find(t => t.path === ticketSel.value) || null;
    let tray = null;
    if (CB.attach) {
      tray = CB.attach.tray($('.aq-imgs', d.m), { changed: update, input: box });
      tray.set([]);
      tray.put(unasked);
      unasked = [];
      CB.attach.intercept(box, files => tray.add(files), { dropOn: d.m });
    }

    // update says what Ask does with what the dialog holds now.
    function update() {
      plan.textContent = u.askPlan({ where, repos: picked(), ticket: ticketOf(), pr: prIn.value, agent: agentutil.agentLabel(run.agent) });
    }

    // setWhere shows where the question reads; picking it by hand makes it where the dialog opens on.
    function setWhere(to, pick) {
      where = to;
      if (pick) store.set(ASK_WHERE, to);
      for (const b of whereBox.children) { const on = b.dataset.where === to; b.setAttribute('aria-checked', String(on)); b.tabIndex = on ? 0 : -1; }
      for (const p of d.m.querySelectorAll('.dn-part')) p.classList.toggle('hidden', p.dataset.part !== to);
      d.error('');
      update();
    }

    // drawRun fills the agent's pickers: the model its default runs named in the box, the models
    // offered by name to pick, and the agent's efforts.
    function drawRun() {
      agentSel.value = run.agent;
      const known = defaults[run.agent].agent || defaults[run.agent].own;
      modelIn.placeholder = agentutil.modelLabel(run.agent, '', known);
      modelIn.value = run.model;
      modelList.innerHTML = agentutil.modelsOf(run.agent).map(m => `<option value="${esc(m.id)}">${esc(m.label)}</option>`).join('');
      effortSel.innerHTML = '<option value="">Default</option>' + agentutil.effortsOf(run.agent).map(e => `<option value="${esc(e)}"${e === run.effort ? ' selected' : ''}>${esc(agentutil.effortLabel(e))}</option>`).join('');
      update();
    }

    // drawRepos offers the clones to read, those picked last checked, else those the main space holds
    // (held); All only while the main space can take them all.
    function drawRepos() {
      const picks = u.repoPicks(clones, store.get(ASK_REPOS, null), held);
      const all = picks.allowed ? '' : ` title="${esc(`${picks.choices.length} clones, more than the ${u.LIMITS.repos} the main space takes: pick the repos to read`)}"`;
      repoBox.innerHTML = picks.choices.length
        ? `<label class="ds-check aq-all"${all}><input type="checkbox" data-all${picks.all ? ' checked' : ''}${picks.allowed ? '' : ' disabled'}><span>All</span></label>` +
          picks.choices.map(c => `<label class="ds-check"><input type="checkbox" value="${esc(c.name)}"${c.on ? ' checked' : ''}><span>${esc(c.name)}</span></label>`).join('')
        : `<div class="dn-hint">${esc(u.noClonesText())}</div>`;
      update();
    }

    function drawTickets() {
      const kept = store.get(ASK_TICKET, '');
      ticketSel.innerHTML = tickets.length
        ? tickets.map(t => `<option value="${esc(t.path)}"${t.key === kept ? ' selected' : ''}>${esc(t.key)}${t.title ? ' · ' + esc(t.title) : ''}</option>`).join('')
        : '<option value="">No ticket\'s workspace is there</option>';
      ticketSel.disabled = !tickets.length;
    }

    // drawRecent lists the questions asked lately, each opening its chat in its workspace, or touring
    // the code of its last answer that came whole as a walkthrough; those of a workspace gone are
    // only named.
    function drawRecent() {
      recentBox.classList.toggle('hidden', !recent.length);
      const walkTip = q => (q.gone ? 'Its workspace is gone' : q.toured ? 'Tour the code its last answer is about, in the Walkthrough tab' : 'No answer to tour yet: none came whole');
      $('.aq-qs', recentBox).innerHTML = recent.map((q, i) => `<div class="aq-q${q.gone ? ' gone' : ''}" role="listitem">` +
        `<button type="button" class="aq-q-open" data-q="open" data-i="${i}"${q.gone ? ' disabled' : ''} title="${q.gone ? 'Its workspace is gone' : 'Open it beside its agent, in its workspace'}">` +
        `<span class="aq-q-title">${esc(q.title)}</span><span class="aq-q-sub">${esc([q.where, dashutil.relTime(q.updated), q.running && 'answering', q.gone && 'its workspace is gone'].filter(Boolean).join(' · '))}</span></button>` +
        `<button type="button" class="tbtn aq-q-walk" data-q="walk" data-i="${i}"${q.gone || !q.toured ? ' disabled' : ''} title="${walkTip(q)}">${ICON_WALK}<span>Walkthrough</span></button></div>`).join('');
    }

    // reopen shows a recent question's chat beside its workspace, the panel maximized, and with walk
    // has the Walkthrough tab tour the code of its last answer that came whole, which the server names.
    async function reopen(q, walk) {
      d.close(false);
      if (!CB.agent || typeof CB.agent.openIn !== 'function') { toast('The Agent tab is not available'); return; }
      const shown = await CB.agent.openIn({ scope: q.root, id: q.id, maximize: true });
      if (shown && walk && CB.walk && typeof CB.walk.answer === 'function') CB.walk.answer({ conversation: q.id });
    }

    // working marks the dialog at work on Ask: Ask, the recent questions, Esc and Cancel wait.
    function working(on) {
      busy = on;
      ok.disabled = on;
      recentBox.classList.toggle('busy', on);
    }

    async function submit() {
      if (busy) return;
      const text = box.value, problem = agentutil.questionProblem(text);
      if (problem) { d.error(problem); box.focus(); return; }
      if (tray && tray.busy()) { d.error('Wait for the images to upload'); return; }
      const req = u.questionRequest({ text, images: tray ? tray.ready() : [], where, repos: picked(), ticket: ticketSel.value, pr: prIn.value });
      if (req.message) { d.error(req.message); return; }
      const model = agentutil.modelOf(modelIn.value);
      if (modelIn.value.trim() && !model) { d.error('A model is a model id, such as claude-opus-5-5'); modelIn.focus(); return; }
      if (!CB.agent || typeof CB.agent.newChat !== 'function') { d.error('The Agent tab is not available'); return; }
      const chat = { agent: run.agent, model, effort: agentutil.effortOf(run.agent, effortSel.value) };
      store.set(ASK_RUN, chat);
      if (where === u.MAIN) store.set(ASK_REPOS, u.keptRepos(picked(), clones));
      if (where === u.TICKET) store.set(ASK_TICKET, (ticketOf() || {}).key || '');
      let opened = null;
      if (req.space) {
        working(true);
        d.error('');
        const repos = req.space.repos || [];
        d.status(req.space.kind === u.PR ? `Fetching ${u.target(req.space.url).ref} into its space…`
          : `Fetching origin/main into the main space's worktrees of ${repos.length === 1 ? repos[0] : repos.length + ' repos'}…`);
        const r = await request('POST', 'askspaces', req.space);
        working(false);
        d.status('');
        if (!r.ok || !r.json) { d.error(said(r)); return; }
        opened = r.json;
      }
      // the question stays the dialog's, its text as ask.draft and its images for its next opening,
      // until the chat took it
      const images = tray ? tray.take() : [];
      clearTimeout(draftTimer);
      store.set(ASK_DRAFT, text);
      d.close(false);
      let took = false;
      try {
        if (opened) await show(opened);
        took = await CB.agent.newChat({ scope: opened ? opened.path : req.scope, ask: text, images, maximize: true, ...chat, kind: agentutil.QUESTION });
      } finally {
        if (took) store.set(ASK_DRAFT, ''); else unasked = images;
      }
      if (opened && took) toast(u.outcomeText(opened), 7000);
    }

    whereBox.addEventListener('click', e => {
      const b = e.target.closest('[data-where]');
      if (b && b.dataset.where !== where) setWhere(b.dataset.where, true);
    });
    whereBox.addEventListener('keydown', e => {
      const step = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[e.key];
      if (!step) return;
      e.preventDefault();
      setWhere(wheres[(wheres.indexOf(where) + step + wheres.length) % wheres.length], true);
      $(`[data-where="${where}"]`, whereBox).focus();
    });
    repoBox.addEventListener('change', e => {
      const boxes = [...repoBox.querySelectorAll('input:not([data-all])')], all = $('[data-all]', repoBox);
      if (e.target.matches('[data-all]')) for (const b of boxes) b.checked = e.target.checked;
      else if (all) all.checked = boxes.every(b => b.checked);
      update();
    });
    agentSel.addEventListener('change', () => {
      Object.assign(run, { agent: agentutil.agentOf(agentSel.value), model: '', effort: agentutil.effortOf(agentSel.value, effortSel.value) });
      drawRun();
    });
    modelIn.addEventListener('input', () => { run.model = modelIn.value.trim(); });
    effortSel.addEventListener('change', () => { run.effort = effortSel.value; });
    for (const x of [ticketSel, prIn]) x.addEventListener(x === prIn ? 'input' : 'change', update);
    box.addEventListener('input', () => {
      clearTimeout(draftTimer);
      draftTimer = setTimeout(() => store.set(ASK_DRAFT, box.value), DRAFT_DELAY);
    });
    recentBox.addEventListener('click', e => {
      const b = e.target.closest('[data-q]'), q = b && !b.disabled && !busy ? recent[+b.dataset.i] : null;
      if (q) reopen(q, b.dataset.q === 'walk');
    });
    d.m.addEventListener('keydown', e => {
      if (e.key !== 'Enter' || e.isComposing || e.target.tagName === 'BUTTON' || (e.target === box && !e.metaKey && !e.ctrlKey)) return;
      e.preventDefault();
      submit();
    });
    ok.onclick = submit;
    box.value = String(question || '').trim() || store.get(ASK_DRAFT, '');
    drawTickets();
    setWhere(where, false);
    drawRun();
    box.focus();

    const [repos, spaces, models, asked] = await Promise.all([request('GET', 'askspaces/repos'), request('GET', 'askspaces'), request('GET', 'agent/models'),
      request('GET', 'agent/sessions?' + new URLSearchParams({ kind: agentutil.QUESTION }))]);
    if (!d.m.isConnected) return;
    const main = list(spaces.json).find(s => s && s.kind === u.MAIN);
    held = main ? u.spaceOf(main).repos : [];
    if (repos.ok && repos.json) { clones = list(repos.json.repos); drawRepos(); } else repoBox.innerHTML = `<div class="dn-hint dn-warn">Cannot list the clones${esc(u.clonesUnder())}: ${esc(said(repos))}</div>`;
    if (models.ok && models.json) { defaults = wtutil.modelDefaults(models.json); drawRun(); }
    if (asked.ok && Array.isArray(asked.json)) {
      recent = u.recentQuestions(asked.json, { projects: S.projects.map(p => p.path), markOf: root => space(root), keyOf: root => agentutil.workspaceKey(board, root) });
      drawRecent();
    }
  }

  // ---- cleaning up

  // draftPlaces are the unpublished drafts of the space at path by place ("api/auth.go:12"), read anew
  // so a clean up never counts from a stale list; [] when its review cannot be read.
  async function draftPlaces(path) {
    const rv = window.CB.reviews, cu = typeof commentsutil !== 'undefined' ? commentsutil : null;
    if (!rv || !cu || !rv.available()) return [];
    try { await rv.load(path); } catch { /* the plan's own count stands in */ }
    const st = rv.state(path);
    return ((st && st.comments) || []).filter(cu.pending).map(c => cu.placeOf(c) || 'a draft');
  }

  // cleanUp shows the dialog that removes an ask space: its terminals end, then its worktrees go with
  // git worktree remove, then its folder. It opens on the preflight every clean up shares (the dry
  // run of POST /api/askspaces/remove), so it names the terminals that end, the one at work, and the
  // unpublished drafts that go. Refused while that would lose something (a terminal at work,
  // uncommitted changes, commits no branch holds, other files in the folder), it says what, and
  // Force, worded by what it gets past, removes it too.
  function cleanUp(path) {
    const s = space(path);
    if (!s) { toast(`${tilde(path)} is no ask space`); return; }
    let busy = false, plan = null;
    const name = u.spaceOf({ ...s, path }).name;
    const d = dialog('as-clean', 'asCleanHead', `<h2 id="asCleanHead">Clean up ${esc(name)}</h2>
      <div class="dn-hint" title="${esc(`${tilde(path)}\n${u.cleanupDetail({ ...s, path })}`)}">${esc(u.cleanupText({ ...s, path }))}</div>
      <div class="as-plan" aria-live="polite"><div class="as-plan-line"><span class="ld-spin"></span> Checking its sessions and drafts…</div></div>
      <label class="ds-check as-force-row" title="Checking its sessions and drafts…"><input type="checkbox" class="as-force" disabled><span class="as-force-text">Force</span></label>
      <div class="row-btns"><button type="button" class="btn cancel">Cancel</button><button type="button" class="btn danger ok" disabled>Clean up</button></div>`, () => busy);
    const [force, ok, planEl, forceText] = ['.as-force', '.ok', '.as-plan', '.as-force-text'].map(x => $(x, d.m));
    const enable = () => { ok.disabled = busy || !plan || plan.refused || (plan.needsForce && !force.checked); };

    async function check() {
      const [r, drafts] = await Promise.all([request('POST', 'askspaces/remove', { path, dryRun: true }), draftPlaces(path)]);
      if (!d.m.isConnected) return;
      plan = u.removalPlan(r.ok ? r.json : null, drafts);
      if (!r.ok) plan.lines.unshift({ tone: 'warn', text: `Could not check its terminals: ${said(r)}` });
      planEl.innerHTML = plan.lines.map(l => `<div class="as-plan-line ${l.tone}">${esc(l.text)}</div>`).join('');
      ok.textContent = plan.remove;
      // Force stands; it is on only when it would change the outcome: something at work, or changes to
      // lose. Off, it says why (w127d).
      const need = !plan.refused && plan.needsForce, row = d.m.querySelector('.as-force-row');
      force.disabled = !need;
      if (!need) force.checked = false;
      forceText.textContent = need ? plan.force : 'Force: not needed';
      row.title = need ? '' : plan.refused ? 'Force does not get past this: close that terminal first' : 'Nothing at work and nothing to lose: no force needed';
      enable();
    }

    async function remove() {
      if (busy) return;
      busy = true;
      enable();
      d.error('');
      d.status(`Cleaning up ${name}…`);
      const r = await request('POST', 'askspaces/remove', { path, force: force.checked });
      busy = false;
      d.status('');
      if (!r.ok) {
        d.error(said(r));
        if (r.status === 409) { await check(); if (plan.needsForce && !force.checked) { d.m.querySelector('.as-force-row').classList.add('warn'); force.focus(); } }
        enable();
        return;
      }
      d.close(false);
      const w = ws();
      if (w && typeof w.closeRemoved === 'function') w.closeRemoved(path); else if (w && typeof w.close === 'function') w.close(path);
      try { await loadProjects(); } catch { /* the tab went already */ }
      const killed = (r.json && r.json.killed) || [];
      toast(`Cleaned up ${name}${killed.length ? `; ended ${killed.join(', ')}` : ''}`);
    }

    force.onchange = enable;
    ok.onclick = remove;
    $('.cancel', d.m).focus(); // on Cancel, as every question before a destructive action starts (CB.confirm)
    check();
  }

  window.CB.askSpace = {
    // openPR shows the dialog that opens the space of the pull request url (a link to type when
    // none is given): confirmed, it is made, or brought to the PR's latest head, and opens.
    openPR,
    // openMain shows the dialog that opens the main space with the repos picked.
    openMain,
    // ask shows Ask a question: a question to ask in the main space, a ticket's workspace or a PR's
    // space, in a chat that reads and explains only, and the questions asked lately; {question}
    // fills its box (the palette's Ask a question about the code)
    ask,
    // cleanUp asks before removing the ask space at path: its worktrees, then its folder.
    cleanUp,
    // openReview shows the dialog that opens a ticket's review space ({key, urls} prefill it):
    // confirmed, it is made, or brought up to date with the PRs it lacks added, and opens.
    openReview,
    // startReview makes or refreshes the review space of {key, urls} without the dialog, then opens it;
    // it answers the space (POST /api/askspaces), or null once a toast said why not.
    startReview,
    // runReviewer starts the review space at path's reviewer in a terminal and shows it; it answers
    // the session's name, or null once a toast said why not.
    runReviewer,
    // follow shows a space as POST /api/askspaces answered it, as after a start: marked, on its
    // Default base, its tab in the agent layout, a new space's first question, the toast.
    follow,
  };
})();
