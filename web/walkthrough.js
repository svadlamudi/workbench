'use strict';
// walkthrough.js: the generated walkthrough of a workspace, in the right panel's Walkthrough tab:
// #wtStatus above the steps (a run's progress, staleness, errors, and the agent, model and effort
// the next run writes with) and #wtChat below them (questions about the shown step). Opening the tab
// on a workspace without a walkthrough (not while the dashboard covers it) generates one (POST
// /api/walkthrough/generate: a headless claude or codex run on the server, with what the viewer
// picked beside Generate, kept as wt.settings), streams the run's events, and shows the result with
// app.js's loadTour. A run its time limit cut off offers Finish Now (POST /api/walkthrough/finish),
// which has it write the walkthrough from what it read. A walkthrough of code (CB.walk.answer, the
// Walkthrough of an answer of a question's chat, agent.js) tours the code an answer is about, with no
// diff, and is kept apart from the workspace's walkthrough of its changes and from the other
// answers': the tab shows one of them (its view, kept as wt.view), names the answer it tours, offers
// the walkthrough of the changes beside it, and its steps open beside the panel, a maximized one
// restored. Each walkthrough has its chat, its conversation's, which another one shown leaves as it
// was. Images pasted or dropped on the chat wait as chips above its question box (CB.attach.tray)
// and go with the next question, or as the question alone. CB.walk is the API. A generation another
// page, `workbench walkthrough` or the server itself started shows as the tab's own, as GET
// /api/walkthrough/current names it (adopt).

(() => {
  const RECHECK_DELAY = 1500; // ms after a Changes reload before asking whether the walkthrough went stale
  const RECHECK_EVERY = 15000; // ms between those questions while the tab shows on a visible page
  // ms a workspace must stay shown before its walkthrough loads: loadTour switches to the project of
  // the walkthrough it opens, which would undo a switch made while it decodes
  const SWITCH_DELAY = 250;
  const STOP_WAIT = 5000;     // ms a stopped job gets to report its end before it counts as stopped
  const CHAT_KEEP = 30;       // questions and answers a walkthrough's chat remembers
  const WALK_CHATS = 6;       // chats a workspace remembers: those of the walkthroughs it showed last
  const TICK = 1000;          // ms between redraws while a run shows its elapsed time
  const AGES = 30000;         // ms between redraws of "generated 5m ago" otherwise
  const FOLLOW = 24;          // px from the bottom within which a list follows what is added
  const INPUT_MAX = 160;      // px the question box grows to
  const GIVE_UP = 10;         // failed reconnects in a row after which a job counts as lost
  // ms a generation can be followed: its limit (walkthrough_timeout, an hour at most) and the turn
  // fixing it, then the 10 minutes the server keeps it
  const JOB_LIFE = 80 * 60e3;
  const LOST = 'The run is gone: Workbench restarted, or the run ended over 10 minutes ago.';
  const NO_CONVERSATION = 'There is no walkthrough conversation to ask yet: generate the walkthrough first.';
  const svg = (body, size) => `<svg viewBox="0 0 16 16" width="${size}" height="${size}">${body}</svg>`;
  const ICON_X = svg('<path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>', 12);
  const ICON_GAUGE = svg('<path d="M2.5 11a5.5 5.5 0 1111 0M8 11l2.6-3.4" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/>', 12);
  // Each agent's mark, as the Agent tab draws it (agent.css colours .ag-mark).
  const MARK = {
    claude: svg('<path d="M8 1.6v12.8M1.6 8h12.8M3.5 3.5l9 9M12.5 3.5l-9 9" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/>', 12),
    codex: svg('<path d="M8 1.6l5.5 3.2v6.4L8 14.4l-5.5-3.2V4.8z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M6.1 6.3L7.9 8l-1.8 1.7M8.7 10h1.5" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/>', 12),
  };
  const mark = agent => `<span class="ag-mark" data-agent="${wtutil.agentOf(agent)}">${MARK[wtutil.agentOf(agent)]}</span>`;

  // states: project id → the workspace's walkthrough state (see state). A job is one run on the
  // server, a generation or an answer, followed through its event stream.
  const states = new Map();
  let statusEl = null, chatEl = null;
  let lastTab = null;    // the right panel tab last reported, null while the panel is hidden
  let runView = null;    // the run drawn in #wtStatus and its live parts
  let chatView = null;   // the chat's parts once drawn
  let frame = 0, tickTimer = 0, tickEvery = 0, recheckTimer = 0, switchTimer = 0, watchTimer = 0;
  let settings = null;   // what the viewer generates with (wtutil.walkSettings of wt.settings), once wtutil loaded
  let defaults = null;   // the model each agent's default runs (wtutil.modelDefaults of GET /api/agent/models)
  let defaultsAsked = false;
  let menuFirst = null;  // the first item of the settings menu shown, to tell it from the app's others

  const tilde = p => String(p || '').replace(/^\/(Users|home)\/[^/]+/, '~');
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const atEnd = el => el.scrollHeight - el.scrollTop - el.clientHeight < FOLLOW;
  const running = j => !!j && !j.run.done;
  const dashShown = () => { const d = $('#dash'); return !!d && !d.classList.contains('hidden'); };

  // setHTML replaces an element's content only when it changed, so redraws never swap a button
  // out from under a click.
  const drawn = new WeakMap();
  function setHTML(el, html) {
    if (drawn.get(el) === html) return;
    el.innerHTML = html;
    drawn.set(el, html);
  }

  // ---- the workspace and the panel

  // active is the workspace the tab is about: the workspace tab's project (the one below the
  // dashboard while that shows), else app.js's project. {pid, root, name}, pid null while a ticket
  // session still creates the workspace; null without a workspace.
  function active() {
    if (!CB.ws) { const p = proj(); return p ? { pid: p.id, root: p.path, name: p.name } : null; }
    const w = CB.ws.active();
    if (!w) return null;
    const p = w.pid && S.projects.find(x => x.id === w.pid);
    return p ? { pid: p.id, root: p.path, name: p.name } : { pid: null, root: w.path, name: w.key || basename(w.path) };
  }
  const activeState = () => { const a = active(); return a && a.pid ? state(a.pid) : null; };
  const projectName = pid => (S.projects.find(p => p.id === pid) || {}).name || pid;

  // shown reports whether the Walkthrough tab shows: the right panel's, else (no right panel) the
  // bottom panel's Walkthroughs tab.
  function shown() {
    if (CB.rp) return !!(CB.rp.visible() && CB.rp.active() === 'walkthrough');
    return !$('#bottom').classList.contains('hidden') && S.bottomTab === 'tour';
  }

  // containers finds #wtStatus and #wtChat. An index.html without them (no right panel) gets its
  // own around the steps, in panes of the bottom panel's Walkthroughs tab.
  function containers() {
    const tour = $('#tSteps') && $('#tSteps').parentElement;
    const make = (id, put) => {
      const pane = Object.assign(document.createElement('div'), { className: 'wt-pane' });
      pane.dataset.pane = 'tour';
      pane.appendChild(Object.assign(document.createElement('div'), { id }));
      put(pane);
      return pane.firstChild;
    };
    statusEl = $('#wtStatus') || (tour ? make('wtStatus', p => tour.before(p)) : null);
    chatEl = $('#wtChat') || (tour ? make('wtChat', p => tour.after(p)) : null);
    if (chatEl) chatEl.setAttribute('data-own-keys', ''); // typing a question fires no app shortcut
    return !!(statusEl && chatEl);
  }

  // ---- state

  function state(pid) {
    let P = states.get(pid);
    if (P) return P;
    states.set(pid, P = {
      pid,
      view: keptView(pid), // the walkthrough the tab shows: of the changes ({}), or of an answer's code (wtutil.walkTarget's)
      current: null,      // GET /api/walkthrough/current of the view: {tour, encoded, generatedAt, fingerprint, stale, sessionId, mode?, …}
      known: new Set(),   // the encoded walkthroughs generated for it that this page saw: a newer one replaces them
      checked: false,     // current was asked for successfully at least once
      fetching: null,     // the latest GET current asked, {view, done}, until it answers
      fetchError: '',
      gen: null,          // the generation job, running or last finished
      starting: '',       // 'generate' or 'finish' while that POST is on its way
      opening: '',        // the walkthrough loadTour is opening
      error: '', stopped: false, lastRun: null,
      finishable: false,  // the run that failed was cut off at its time limit: Finish Now can finish it
      lastPick: null,     // what the last generation asked for, {agent, model, effort}, which a finish keeps
      lastTarget: {},     // what it is of (its job's target, wtutil.walkTarget's), which Try Again asks for again
      autoTried: false,   // generated, or tried to, since the page loaded: opening the tab generates only once
      autoLoaded: false,  // showed its walkthrough since the page loaded, or since a new one came
      wantAuto: false,    // the tab was opened: the next settle may generate, or open the first step
      talks: [],          // the chats about its walkthroughs, the one shown last first: {session, walk (its generatedAt), msgs}
      asking: null, askJob: null, draft: '',
      images: [],         // the images waiting above the question box for the next question (CB.attach.tray's list)
    });
    restore(P);
    return P;
  }

  const chatKey = pid => 'wt.chat.' + pid;
  function saveChat(P) { store.set(chatKey(P.pid), { talks: P.talks.map(t => ({ session: t.session, walk: t.walk, msgs: keptChat(t.msgs) })) }); }

  // chatOf is the chat about the walkthrough the tab shows, null without one.
  const chatOf = P => (P.current && P.talks.find(t => wtutil.sameConversation(t, P.current))) || null;
  const msgsOf = P => (chatOf(P) || { msgs: [] }).msgs;

  // keptView is the walkthrough the tab showed last for a workspace (store 'wt.view'); setView shows
  // another, its own walkthrough looked for anew.
  function keptView(pid) {
    const all = store.get('wt.view', {});
    return wtutil.walkTarget(all && typeof all === 'object' ? all[pid] : null);
  }
  function setView(P, view) {
    const to = wtutil.walkTarget(view);
    if (wtutil.sameWalk(P.view, to)) { P.view = to; return; }
    Object.assign(P, { view: to, current: null, checked: false, fetchError: '' });
    const all = store.get('wt.view', {}), views = all && typeof all === 'object' ? all : {};
    if (to.mode) views[P.pid] = to; else delete views[P.pid];
    store.set('wt.view', views);
    fetchCurrent(P).then(render);
  }

  // keptChat is what wtutil.keepChat keeps of a chat, with each question's images, which it leaves
  // out: the same last CHAT_KEEP questions.
  function keptChat(msgs) {
    const asked = (Array.isArray(msgs) ? msgs : []).filter(m => m && typeof m.q === 'string').slice(-CHAT_KEEP);
    return wtutil.keepChat(asked, CHAT_KEEP).map((m, i) => {
      const images = typeof attachutil === 'undefined' ? [] : attachutil.keepImages(asked[i].images);
      return images.length ? { ...m, images } : m;
    });
  }

  // rememberGen keeps a running generation's job across reloads (store 'wt.gen'), so a reloaded
  // page follows it again instead of starting another.
  function rememberGen(P, j) {
    const all = store.get('wt.gen', {});
    const jobs = all && typeof all === 'object' ? all : {};
    if (j) jobs[P.pid] = { id: j.id, started: j.started, prev: j.prev, finish: j.finish, pick: j.pick, target: j.target }; else delete jobs[P.pid];
    store.set('wt.gen', jobs);
  }

  // restore brings back the chat and follows again the jobs still running when the page unloaded;
  // their streams replay what they said so far.
  function restore(P) {
    P.talks = wtutil.talksOf(store.get(chatKey(P.pid), null)).slice(0, WALK_CHATS).map(t => ({ ...t, msgs: keptChat(t.msgs) }));
    for (const m of P.talks.flatMap(t => t.msgs)) {
      if (m.state !== 'sending' && m.state !== 'streaming') continue;
      if (m.job && !P.asking) { m.a = ''; listen(P, m, job(P, 'ask', m.job)); } else { m.state = 'error'; m.error = 'The page reloaded before the answer came.'; }
    }
    const g = (store.get('wt.gen', {}) || {})[P.pid];
    if (!g) return;
    if (typeof g.id === 'string' && g.id && Date.now() - (+g.started || 0) < JOB_LIFE) {
      generation(P, job(P, 'generate', g.id, { started: +g.started, prev: typeof g.prev === 'string' ? g.prev : '', finish: g.finish === true,
        pick: g.pick && typeof g.pick === 'object' ? wtutil.runOf(g.pick) : null, target: g.target && typeof g.target === 'object' ? wtutil.walkTarget(g.target) : null }));
    } else rememberGen(P, null); // long over: what it made, if anything, is the current walkthrough
  }

  // job is a run to follow; a generation's also says whether it finishes one cut off (finish), what
  // it asked for (pick, null when unknown) and, for a walkthrough of code, what it tours (target,
  // wtutil.walkTarget's).
  const job = (P, kind, id, { started = Date.now(), prev = '', finish = false, pick = null, target = null } = {}) =>
    ({ kind, id, pid: P.pid, run: wtutil.newRun(), seen: 0, attempts: 0, ctrl: null, started, prev, finish, pick, target, stopping: 0, dropped: false });

  // ---- requests

  // request sends a call as JSON: {ok, status, json, text}, json null for a plain message. A 401
  // goes to the login page as api() does.
  async function request(method, path, body) {
    const opts = { method, headers: {} };
    if (body !== undefined) { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
    const res = await fetch('/api/' + path, opts);
    if (res.status === 401) { location.href = '/login.html' + location.hash; throw new Error('unauthorized'); }
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* a plain message */ }
    return { ok: res.ok, status: res.status, json, text: text.trim() || res.statusText };
  }
  const failed = err => ({ ok: false, status: 0, json: null, text: err.message });

  // follow reads a job's events (GET /api/walkthrough/events) into its run until the done event.
  // The server replays a job's events to every reader, so after a dropped connection it reads from
  // the start again and skips what it handled; a job the server no longer knows ends lost.
  async function follow(j, onEvent) {
    while (!j.run.done && !j.dropped) {
      const ctrl = j.ctrl = new AbortController();
      let res = null;
      try { res = await fetch('/api/walkthrough/events?' + new URLSearchParams({ job: j.id }), { signal: ctrl.signal, cache: 'no-store', headers: { Accept: 'text/event-stream' } }); } catch { /* down, restarting or dropped */ }
      if (j.dropped) break;
      if (res && res.status === 401) { location.href = '/login.html' + location.hash; break; }
      if (res && res.status === 404) { wtutil.fold(j.run, { type: 'done', ok: false, lost: true, error: LOST }); onEvent(); break; }
      if (res && res.ok && res.body) {
        const feed = wtutil.sseParser(), fresh = wtutil.replayFilter(j);
        const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
        try {
          while (!j.run.done) {
            const { value, done } = await reader.read();
            if (done) break;
            for (const msg of feed(value)) {
              if (!fresh()) continue;
              j.attempts = 0;
              wtutil.fold(j.run, wtutil.parseEvent(msg));
              onEvent();
            }
          }
        } catch { /* dropped or aborted */ }
        if (j.run.done) ctrl.abort(); // the server may keep the stream open
      }
      if (j.run.done || j.dropped) break;
      if (j.attempts >= GIVE_UP) { wtutil.fold(j.run, { type: 'done', ok: false, lost: true, error: LOST }); onEvent(); break; }
      await sleep(dashutil.backoff(j.attempts++));
    }
  }

  // stop asks the server to cancel a job; one that does not report its end soon counts as stopped.
  async function stop(j) {
    if (!running(j) || j.stopping) return;
    j.stopping = Date.now();
    render();
    const r = await request('POST', 'walkthrough/cancel', { job: j.id }).catch(failed);
    const give = () => {
      if (!running(j)) return;
      wtutil.fold(j.run, { type: 'done', ok: false, error: 'stopped' });
      j.dropped = true;
      if (j.ctrl) j.ctrl.abort();
    };
    if (r.status === 404) give(); else setTimeout(give, STOP_WAIT);
  }

  // ---- the walkthrough

  // fetchCurrent asks for the walkthrough the tab shows; calls made while one runs share it, but a
  // fresh one asks anew, as a run that wrote a walkthrough does: an ask begun before it was written,
  // or before the view changed, would answer none. Only the latest ask's answer counts.
  function fetchCurrent(P, fresh = false) {
    if (fresh || !P.fetching || !wtutil.sameWalk(P.fetching.view, P.view)) {
      const view = P.view;
      const f = P.fetching = { view, done: (async () => {
        const r = await request('GET', 'walkthrough/current?' + new URLSearchParams({ project: P.pid, ...wtutil.walkQuery(view) })).catch(failed);
        if (P.fetching !== f) return;
        if (r.ok || r.status === 404) {
          P.fetchError = '';
          P.checked = true;
          setCurrent(P, r.ok ? wtutil.currentOf(r.json) : null);
          adopt(P, r.json);
        } else P.fetchError = wtutil.errorText(r);
      })().finally(() => { if (P.fetching === f) P.fetching = null; }) };
    }
    return P.fetching.done;
  }

  // adopt follows a generation of the walkthrough the tab shows that the server says runs, which
  // another page, `workbench walkthrough` or the server itself, for a ticket come to await review,
  // started, as this page's own: the tab shows its progress, then what it wrote.
  function adopt(P, body) {
    const run = wtutil.runningOf(body, P.view);
    if (!run || P.starting || running(P.gen) || (P.gen && P.gen.id === run.id)) return;
    generation(P, job(P, 'generate', run.id, { prev: P.current ? P.current.encoded : '', target: run.target }));
  }

  // setCurrent records the walkthrough the tab shows. Questions belong to the conversation that wrote
  // it, so each walkthrough has its chat, which shows again with it, the conversation going on under a
  // new id too; a new one starts empty, and the chats of the WALK_CHATS shown last are kept.
  function setCurrent(P, cur) {
    P.current = cur;
    if (cur) P.known.add(cur.encoded);
    const session = cur && typeof cur.sessionId === 'string' ? cur.sessionId : '';
    const walk = cur && typeof cur.generatedAt === 'string' ? cur.generatedAt : '';
    const i = session ? P.talks.findIndex(t => wtutil.sameConversation(t, cur)) : -1;
    if (!session || (i === 0 && P.talks[0].session === session && P.talks[0].walk === walk)) return;
    const t = i >= 0 ? P.talks.splice(i, 1)[0] : { msgs: [] };
    P.talks = [Object.assign(t, { session, walk }), ...P.talks].slice(0, WALK_CHATS);
    saveChat(P);
  }

  // sync brings the shown workspace's walkthrough up to date. Opening the tab ('open') may also
  // generate one: once per workspace and page load, when it has none and none is running, and not
  // while the dashboard covers the workspace (a run of minutes nobody looks at), which then offers
  // Generate instead.
  async function sync(why) {
    const P = activeState();
    loadDefaults();
    render();
    if (!P) return;
    if (why === 'open') P.wantAuto = true;
    await fetchCurrent(P);
    settle(P);
  }

  // loadDefaults asks once which model each agent's default runs (GET /api/agent/models), which the
  // model picker names.
  function loadDefaults() {
    if (defaultsAsked) return;
    defaultsAsked = true;
    request('GET', 'agent/models').then(r => {
      if (!r.ok || !r.json) return;
      defaults = wtutil.modelDefaults(r.json);
      render();
    }).catch(() => { defaultsAsked = false; });
  }

  // settle acts on what sync found while the tab shows the workspace: the steps list shows the
  // workspace's walkthrough unless it shows one the user picked there; a walkthrough of another
  // workspace never stays. Opening the tab also opens the walkthrough's first step, as Next would,
  // leaving the keyboard where it is.
  function settle(P) {
    const a = active();
    if (!a || a.pid !== P.pid || S.pid !== P.pid || !shown()) { P.wantAuto = false; render(); return; }
    const foreign = !!S.tour && !wtutil.belongs(S.tour, a.root);
    if (P.current && (foreign || (!S.tour && !P.autoLoaded))) openCurrent(P, P.wantAuto);
    else if (!P.current && foreign) endTour();
    if (P.wantAuto && !dashShown() && P.checked && !P.current && !P.view.mode && !P.starting && !running(P.gen) && !P.autoTried && !P.error) generate(P, false);
    P.wantAuto = false;
    render();
  }

  // openCurrent shows the workspace's walkthrough, opening its first step with navigate (not while
  // the dashboard covers the editor).
  async function openCurrent(P, navigate) {
    const c = P.current;
    if (!c || S.pid !== P.pid || P.opening === c.encoded) return;
    P.autoLoaded = true;
    if (S.tour && S.tour.raw === c.encoded) { if (navigate && !dashShown()) goStep(0); return; }
    P.opening = c.encoded;
    try { await loadTour(c.encoded, 0, navigate && !dashShown()); } finally { if (P.opening === c.encoded) P.opening = ''; render(); }
    // the tab came to show another walkthrough while this one loaded: that one shows instead
    if (P.current && P.current.encoded !== c.encoded && S.tour && S.tour.raw === c.encoded) openCurrent(P, navigate);
  }

  // generate starts a generation with what the viewer picked (wt.settings): of the changes, or with
  // target (wtutil.walkTarget's) a walkthrough of code of an answer, its topic naming it here alone
  // until the server names the question the answer answers. The tab then shows what the run writes,
  // or with no run the walkthrough there is; one another page started is followed, and said.
  async function generate(P, force, target = {}) {
    if (!P || P.starting || running(P.gen)) return;
    const pick = wtutil.walkPick(settings), { topic, ...asked } = target;
    Object.assign(P, { autoTried: true, error: '', finishable: false, stopped: false, starting: 'generate', lastRun: null, lastTarget: target });
    render();
    const r = await request('POST', 'walkthrough/generate', { project: P.pid, force: !!force, ...pick, ...asked }).catch(failed);
    P.starting = '';
    const id = wtutil.jobId(r.json), cur = r.ok ? wtutil.currentOf(r.json) : null, mine = r.status === 202;
    if (id && (mine || r.status === 409)) {
      const writes = wtutil.walkTarget(r.json), prev = P.current && wtutil.sameWalk(P.view, writes) ? P.current.encoded : '';
      if (!mine && !wtutil.sameWalk(writes, target)) toast(`${busyText(writes)}: the tab follows it`, 6000);
      generation(P, job(P, 'generate', id, { prev, pick: mine ? pick : null, target: writes }));
    } else if (cur) { setView(P, cur); setCurrent(P, cur); ready(P, true); }
    else P.error = 'Cannot start the run: ' + wtutil.errorText(r);
    render();
  }

  // busyText says what a generation running writes a walkthrough of (its job's target).
  const busyText = target => (wtutil.walkAbout(target) ? `A walkthrough of ${wtutil.walkAbout(target)} is being written` : 'The walkthrough of the workspace is being written');

  // finish has the run its time limit cut off write the walkthrough now from what it read, in its
  // conversation (POST /api/walkthrough/finish), followed as a generation.
  async function finish(P) {
    if (!P || P.starting || running(P.gen)) return;
    Object.assign(P, { error: '', finishable: false, stopped: false, starting: 'finish', lastRun: null });
    render();
    const r = await request('POST', 'walkthrough/finish', { project: P.pid }).catch(failed);
    P.starting = '';
    const id = wtutil.jobId(r.json), mine = r.status === 202;
    const writes = wtutil.walkTarget(r.json), prev = P.current && wtutil.sameWalk(P.view, writes) ? P.current.encoded : '';
    if (id && (mine || r.status === 409)) generation(P, job(P, 'generate', id, { prev, finish: mine, pick: mine ? P.lastPick : null, target: writes }));
    else P.error = 'Cannot finish the run: ' + wtutil.errorText(r);
    render();
  }

  // generation follows a generation job to its end, the tab showing what it writes a walkthrough of,
  // and no longer what the run before it left: its error, Finish Now, stop and log.
  function generation(P, j) {
    Object.assign(P, { gen: j, error: '', finishable: false, stopped: false, lastRun: null });
    if (j.pick) P.lastPick = j.pick;
    P.lastTarget = wtutil.walkTarget(j.target);
    setView(P, j.target);
    rememberGen(P, j);
    schedule();
    follow(j, schedule).then(() => generated(P, j));
  }

  async function generated(P, j) {
    if (P.gen !== j) return;
    rememberGen(P, null);
    const d = j.run.done || { ok: false, error: '' };
    P.lastRun = j.run;
    if (j.stopping) { P.stopped = true; render(); return; }
    if (!d.ok && !d.lost) { P.error = d.error || 'The run failed.'; P.finishable = !!d.finishable; render(); return; }
    // what the run wrote shows at once, named after what it asked for, until the server's record of it
    // comes, so the walkthrough before it never lends it its label; its conversation, as done names
    // it, has its chat take a question at once
    const made = () => ({ tour: d.tour, encoded: d.encoded, generatedAt: d.generatedAt || new Date().toISOString(), stale: false, sessionId: d.sessionId,
      ...(j.pick || {}), ...(j.target || {}) });
    const early = d.ok && !!d.encoded && !!j.pick;
    if (early) { setCurrent(P, made()); ready(P, true); }
    await fetchCurrent(P, true);
    if (P.gen !== j) return; // another run started meanwhile
    if (!P.current && d.ok && d.encoded) setCurrent(P, made());
    if (!P.current || (d.lost && P.current.encoded === j.prev)) { P.error = d.lost ? LOST : 'The run ended without a walkthrough.'; render(); return; }
    if (early && P.current.encoded === d.encoded) render(); else ready(P, d.ok);
  }

  // ready shows a new walkthrough at once when the tab shows its workspace, unless the steps list
  // shows another walkthrough the user picked there (an older generated one is fine); else the next
  // look at the workspace shows it. A walkthrough of code opens beside the panel, which a question's
  // chat left maximized.
  function ready(P, navigate) {
    const a = active();
    const here = !!a && a.pid === P.pid && S.pid === P.pid && shown();
    if (here && (!S.tour || !wtutil.belongs(S.tour, a.root) || P.known.has(S.tour.raw))) {
      if (navigate && P.current && P.current.mode === wtutil.CODE && CB.rp && CB.rp.maximized()) CB.rp.maximize(false);
      openCurrent(P, navigate);
    } else {
      P.autoLoaded = false;
      if (!here) toast(`The walkthrough of ${projectName(P.pid)} is ready`, 5000);
    }
    render();
  }

  async function recheck() {
    const P = activeState();
    if (!P) return;
    await fetchCurrent(P);
    render();
  }

  // ---- questions

  // ask sends a question about the shown step, with images ([{path, url, type}], uploaded already;
  // with them its text may be empty), to the conversation of the walkthrough the tab shows and
  // streams the answer into its chat.
  async function ask(P, text, images = []) {
    const q = String(text || '').trim(), talk = P && chatOf(P);
    if (!talk || (!q && !images.length) || P.asking || running(P.gen)) return false;
    const a = active();
    const mine = !!S.tour && !!a && a.pid === P.pid && wtutil.belongs(S.tour, a.root);
    const step = mine ? wtutil.stepContext(S.tour) : null;
    const m = { q, step, stepPath: step ? S.tour.steps[step.index].path || '' : '', a: '', state: 'sending', error: '', job: '', tools: '' };
    if (images.length) m.images = images;
    talk.msgs.push(m);
    if (talk.msgs.length > CHAT_KEEP) talk.msgs.splice(0, talk.msgs.length - CHAT_KEEP);
    P.asking = m;
    saveChat(P);
    renderChat(true);
    const body = { project: P.pid, question: q, ...wtutil.walkQuery(P.current) };
    if (step) body.step = step;
    if (images.length) body.images = images.map(im => im.path);
    const r = await request('POST', 'walkthrough/ask', body).catch(failed);
    const id = wtutil.jobId(r.json);
    if (r.ok && id) {
      m.job = id;
      m.state = 'streaming';
      saveChat(P);
      const j = job(P, 'ask', id);
      listen(P, m, j);
      if (m.stopWanted) stop(j); // Stop came before the job
    } else {
      m.state = 'error';
      m.error = r.status === 409 && !(r.json && r.json.error) ? NO_CONVERSATION : 'Cannot ask: ' + wtutil.errorText(r);
      P.asking = null;
      saveChat(P);
    }
    renderChat();
    return true;
  }

  // listen streams an answer into its chat message.
  function listen(P, m, j) {
    P.asking = m;
    P.askJob = j;
    follow(j, () => { m.a = j.run.text; schedule(); }).then(() => {
      const d = j.run.done || { ok: false, error: '' };
      if (d.answer) m.a = d.answer;
      m.state = j.stopping ? 'stopped' : d.ok ? 'done' : 'error';
      m.error = m.state === 'error' ? (d.lost ? LOST : d.error || 'No answer came.') : '';
      m.tools = wtutil.toolSummary(j.run.log);
      if (P.asking === m) { P.asking = null; P.askJob = null; }
      saveChat(P);
      render();
    });
  }

  // stopAsk stops the answer coming, or the question on its way, which then stops once it has a job.
  function stopAsk(P) {
    if (!P || !P.asking) return;
    if (P.askJob && P.asking.job === P.askJob.id) stop(P.askJob);
    else P.asking.stopWanted = true;
    renderChat();
  }

  // uploading reports whether images still upload into a chat's question box; withImages whether it
  // holds uploaded ones, which make a question without text.
  const uploading = v => !!v.tray && v.tray.busy();
  const withImages = v => !!v.tray && v.tray.ready().length > 0;

  function send() {
    const v = chatView, P = activeState();
    if (!v || !P || (!v.input.value.trim() && !withImages(v) && !uploading(v))) return;
    if (P.asking) { toast('Wait for the answer, or stop it'); return; }
    if (running(P.gen)) { toast('Wait for the walkthrough to finish'); return; }
    if (!chatOf(P)) { toast(NO_CONVERSATION); return; }
    if (uploading(v)) { toast('Wait for the images to upload'); return; }
    const text = v.input.value;
    v.input.value = P.draft = '';
    autosize();
    ask(P, text, v.tray ? v.tray.take() : []);
  }

  // attachImages puts images pasted or dropped on the chat above the question box of the workspace
  // shown, for its next question.
  function attachImages(files) {
    const v = chatView, P = activeState();
    if (!v || !v.tray || !P) return;
    v.tray.set(P.images);
    v.tray.add(files);
    v.input.focus({ preventScroll: true });
  }

  // addImages puts images uploaded already ([{path, url, type}]) above the question box of the
  // workspace shown, as Ask About Selection does with a question the chat could not take.
  function addImages(images) {
    const v = chatView, P = activeState();
    if (!v || !v.tray || !P || !images || !images.length) return;
    v.tray.set(P.images);
    v.tray.put(images);
  }

  // gotoRef opens a code link of an answer: a bare line or file name is about the step the
  // question was asked on, and a file name that may be next to that step's file or at the project
  // root opens the one that exists.
  async function gotoRef(target, stepPath) {
    const a = active();
    const all = wtutil.resolveRefs(target, { root: a ? a.root : '', stepPath });
    if (!all.length) return;
    const r = (all.length > 1 && a && a.pid && await existing(a, all)) || all[0];
    if (typeof revealEditor === 'function') revealEditor(); // app.js: out from under the dashboard and a maximized panel
    else if (dashShown() && CB.ws && a) CB.ws.open(a.root, { activate: true });
    openFile(r.path, { line: r.a, col: 0, center: true }).then(f => { setMarks(f, [[r.a, r.b]]); revealRange(f, r.a, r.b); recordHistory(true); }).catch(() => {});
  }

  // existing is the first of the places that names a file of the project's tree.
  async function existing(a, places) {
    for (const r of places) {
      if (!r.path.startsWith(a.root + '/')) continue;
      const rel = r.path.slice(a.root.length + 1), cut = rel.lastIndexOf('/');
      const ents = await api('tree', { project: a.pid, dir: cut < 0 ? '' : rel.slice(0, cut) }).catch(() => null);
      if (Array.isArray(ents) && ents.some(e => e && !e.dir && e.name === rel.slice(cut + 1))) return r;
    }
    return null;
  }

  // linkRefs turns the file:line references in an answer's text into code links, leaving links and
  // code blocks alone.
  function linkRefs(root) {
    const skip = n => (n.parentElement && n.parentElement.closest('a, pre') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT);
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, { acceptNode: skip });
    const nodes = [];
    for (let n = walker.nextNode(); n; n = walker.nextNode()) nodes.push(n);
    for (const n of nodes) {
      const refs = wtutil.findRefs(n.data);
      if (!refs.length) continue;
      const frag = document.createDocumentFragment();
      let at = 0;
      for (const r of refs) {
        frag.append(n.data.slice(at, r.start));
        const link = Object.assign(document.createElement('a'), { className: 'goto', textContent: n.data.slice(r.start, r.end) });
        link.dataset.goto = r.target;
        frag.append(link);
        at = r.end;
      }
      frag.append(n.data.slice(at));
      n.replaceWith(frag);
    }
  }

  // answerDoc renders an answer with the Markdown preview's renderer and sanitizer, so emphasis,
  // tables, quotes and nested lists show as Claude means them. Code links ([name](L42),
  // [name](path/to/file.go:40-52)) open in the editor and web links in a new tab; the images of the
  // attachments folder show, opening full size in a new tab; other links and images would point at
  // Workbench itself or load from the web, so they stay text. Raw HTML in an answer gets none of the
  // app's classes; code blocks are highlighted after they are dropped (by Monaco, which colours the
  // ones it has not seen yet once they are in the page).
  function answerDoc(md) {
    const frag = dropForeignClasses(sanitizeMarkdownHTML(renderMarkdownDoc(md)));
    if (typeof highlightFence === 'function') for (const pre of frag.querySelectorAll('pre[data-lang]')) pre.innerHTML = highlightFence(pre.textContent, pre.dataset.lang);
    if (typeof colorFences === 'function') colorFences(frag);
    for (const a of frag.querySelectorAll('a[href]')) {
      const href = a.getAttribute('href');
      if (/^(https?:|mailto:)/i.test(href) || mdIsAttachment(href)) { a.target = '_blank'; a.rel = 'noopener noreferrer'; continue; }
      const target = wtutil.codeTarget(href);
      a.removeAttribute('href');
      if (target) { a.className = 'goto'; a.dataset.goto = target; } else a.title = href;
    }
    for (const img of frag.querySelectorAll('img')) if (!mdIsAttachment(img.getAttribute('src'))) img.replaceWith(img.alt || '');
    return frag;
  }

  // ---- drawing

  // schedule redraws on the next frame: events come in bursts.
  function schedule() {
    if (!frame) frame = requestAnimationFrame(() => { frame = 0; render(); });
  }

  function render() {
    if (!statusEl) return;
    renderStatus();
    renderChat();
    ticking();
    watching();
  }

  // ticking redraws every second while the tab shows a running job (its elapsed time), else now and
  // then for the ages.
  function ticking() {
    const busy = [...states.values()].some(P => running(P.gen) || P.asking);
    const every = !shown() ? 0 : busy ? TICK : AGES;
    if (every === tickEvery) return;
    clearInterval(tickTimer);
    tickEvery = every;
    tickTimer = every ? setInterval(render, every) : 0;
  }

  // watching asks again every RECHECK_EVERY whether the workspace's walkthrough went stale, while the
  // tab shows on a visible page: an edit in a terminal or by a background session brings no Changes
  // reload or window focus for up to a minute. A look still on its way is shared, not repeated
  // (fetchCurrent), and none starts during a generation, whose end looks for itself.
  function watching() {
    const P = activeState();
    const on = shown() && !document.hidden && !!P && !running(P.gen);
    if (on === !!watchTimer) return;
    clearInterval(watchTimer);
    watchTimer = on ? setInterval(recheck, RECHECK_EVERY) : 0;
  }

  const note = html => `<div class="wt-note">${html}</div>`;
  // changesLink shows the walkthrough of the workspace a's changes, beside a walkthrough of code.
  const changesLink = a => `<button class="wt-link" data-act="changes" title="Show the walkthrough of the workspace's changes. This one stays: Walkthrough under its answer opens it again">Walkthrough of ${esc(a.name)}</button>`;
  // ofHTML names what a run writes a walkthrough of: the workspace a, or the answer about names in it.
  const ofHTML = (about, a) => (about ? `${esc(about)} in <b>${esc(a.name)}</b>` : `<b>${esc(a.name)}</b>`);
  const button = (act, label, primary, title = '') => `<button class="tbtn${primary ? ' primary' : ''}" data-act="${act}"${title ? ` title="${esc(title)}"` : ''}>${label}</button>`;
  const closeButton = `<button class="icon-btn" data-act="dismiss" title="Dismiss">${ICON_X}</button>`;
  const banner = (kind, html, buttons) => `<div class="wt-banner wt-${kind}"><div class="wt-banner-text">${html}</div><div class="wt-banner-btns">${buttons}</div></div>`;
  const lineHTML = (l, root) => (l.kind === 'tool'
    ? `<div class="wt-line wt-tool">${esc(wtutil.toolLine(l.name, l.detail, root, l))}</div>`
    : `<div class="wt-line wt-st">${esc(l.text)}</div>`);

  function renderStatus() {
    const a = active(), P = a && a.pid ? state(a.pid) : null;
    if (P && running(P.gen)) { drawRun(P.gen, a); return; }
    runView = null;
    setHTML(statusEl, statusHTML(a, P));
  }

  function statusHTML(a, P) {
    if (!a) return note('Open a workspace to see its walkthrough.');
    if (!P) return note(`<span class="spin"></span>The walkthrough can start once the ticket session has created <code>${esc(tilde(a.root))}</code>.`);
    if (P.starting) return note(`<span class="spin"></span>${P.starting === 'finish' ? 'Finishing the walkthrough of' : 'Starting a walkthrough of'} ${ofHTML(P.starting === 'finish' ? '' : wtutil.walkAbout(P.lastTarget), a)}…`);
    if (P.error) {
      const by = P.lastPick ? wtutil.agentLabel(P.lastPick.agent) : 'it';
      const buttons = P.finishable
        ? button('finish', 'Finish Now', true, `Have ${by} write the walkthrough now from what it has read, in the same conversation`) + button('generate', 'Try Again', false, 'Start over')
        : button('generate', 'Try Again', true);
      return banner('err', `<b>Couldn't generate the walkthrough.</b><div class="wt-errtext">${esc(P.error)}</div>` +
        (P.finishable ? `<div class="wt-dim">Finish Now has ${esc(by)} write it from what it has read so far; Try Again starts over.</div>` : '') +
        `${runDetails(P.lastRun, a.root)}${settingsHTML()}`, buttons + closeButton);
    }
    if (P.stopped) return banner('info', `Walkthrough generation stopped.${settingsHTML()}`, button('generate', 'Generate', true) + closeButton);
    // a walkthrough of code shows with the way back to the workspace's walkthrough of its changes
    const c = P.current, of = wtutil.walkAbout(P.view), back = of ? changesLink(a) : '';
    if (c) {
      const age = c.generatedAt ? dashutil.ago(c.generatedAt) : '';
      const by = esc(wtutil.runLabel(c)), about = wtutil.walkAbout(c);
      const showing = !!S.tour && S.tour.raw === c.encoded;
      if (showing && c.stale) {
        const why = about ? `The code this walkthrough of ${esc(about)} tours changed` : 'The changes in this workspace moved on';
        return banner('warn', `<b>Out of date.</b> ${why} since it was generated${age ? ' ' + age : ''} (${by}).${settingsHTML()}`, back + button('regen', 'Regenerate', true));
      }
      if (showing) {
        const tours = about ? `Tours ${esc(about)}` : 'Generated';
        return `<div class="wt-meta"><span>${tours} · ${by}${age ? ' · ' + age : ''}</span>${back}</div><div class="wt-genrow">${settingsHTML()}` +
          `<button class="wt-link" data-act="regen" title="${about ? 'Write a new walkthrough of the code of this answer' : 'Write a new walkthrough of the workspace\'s changes'}, with these settings">Regenerate</button></div>${droppedHTML(c)}`;
      }
      const title = (c.tour && c.tour.title) || 'Generated walkthrough';
      return banner('info', `<b>${esc(title)}</b><div class="wt-dim">The walkthrough of ${about ? esc(about) : 'this workspace'} · ${by}${age ? ' · ' + age : ''}${c.stale ? ' · out of date' : ''}</div>${droppedHTML(c)}`, back + button('open', 'Open', true));
    }
    if (P.fetchError) return banner('err', `Cannot look for a walkthrough: ${esc(P.fetchError)}`, back + button('recheck', 'Retry'));
    if (P.checked && of) return banner('info', `No walkthrough of ${esc(of)} yet. Claude or Codex can write one of the code it is about.${settingsHTML()}`, back + button('generate-view', 'Generate Walkthrough', true));
    if (P.checked) return banner('info', `No walkthrough of <b>${esc(a.name)}</b> yet. Claude or Codex can write one from the workspace's changes.${settingsHTML()}`, button('generate-view', 'Generate Walkthrough', true));
    return '';
  }

  // settingsHTML is the row of what the next generation runs with: the agent, model and effort
  // pickers, the viewer's (wt.settings).
  function settingsHTML() {
    const p = wtutil.walkPick(settings), label = wtutil.agentLabel(p.agent);
    const model = wtutil.modelLabel(p.agent, p.model, defaults[p.agent].own);
    return '<div class="wt-gen" role="group" aria-label="What writes the walkthrough">' +
      `<button class="wt-pick" data-act="pick-agent" data-menu title="The agent that writes the walkthrough: Claude Code or Codex">${mark(p.agent)}<span>${esc(label)}</span><span class="chev-d"></span></button>` +
      `<button class="wt-pick" data-act="pick-model" data-menu title="${esc(label)}'s model: ${esc(model)}"><span>${esc(model)}</span><span class="chev-d"></span></button>` +
      `<button class="wt-pick" data-act="pick-effort" data-menu title="${esc(label)}'s effort: ${esc(p.effort || 'its default')}">${ICON_GAUGE}<span>${esc(p.effort || 'default')}</span><span class="chev-d"></span></button></div>`;
  }

  // droppedHTML tells of the steps a walkthrough lost: those still failing their check after Claude's
  // fix, which the server left out.
  function droppedHTML(c) {
    const lines = (Array.isArray(c.dropped) ? c.dropped : []).filter(d => typeof d === 'string' && d).map(d => 'Dropped ' + d);
    return lines.length ? `<div class="wt-drops">${lines.map(l => `<div class="wt-line" title="${esc(l)}">${esc(l)}</div>`).join('')}</div>` : '';
  }

  function runDetails(run, root) {
    if (!run || !run.log.length) return '';
    return `<details class="wt-details"><summary>What the run did</summary><div class="wt-log">${run.log.map(l => lineHTML(l, root)).join('')}</div></details>`;
  }

  // drawRun shows a running generation: elapsed time and Stop, the progress lines (appended, so
  // a scrolled-back list stays put) and the model's last words.
  function drawRun(j, a) {
    if (!runView || runView.job !== j) {
      drawn.delete(statusEl);
      statusEl.innerHTML = '<div class="wt-run"><div class="wt-run-head"><span class="spin"></span><span class="wt-run-title"></span><span class="wt-elapsed"></span>'
        + '<button class="tbtn" data-act="stop" title="Stop the run">Stop</button></div><div class="wt-log"></div><div class="wt-say hidden"></div></div>';
      runView = { job: j, lines: 0, title: $('.wt-run-title', statusEl), elapsed: $('.wt-elapsed', statusEl), log: $('.wt-log', statusEl), say: $('.wt-say', statusEl), stop: $('[data-act="stop"]', statusEl) };
    }
    const v = runView;
    const what = j.finish ? 'Finishing the walkthrough of' : `${j.prev ? 'Regenerating' : 'Generating'} a walkthrough of`;
    setHTML(v.title, j.stopping ? 'Stopping…' : `${what} ${ofHTML(wtutil.walkAbout(j.target), a)}${j.pick ? ` <span class="wt-dim">· ${esc(wtutil.runLabel(j.pick))}</span>` : ''}`);
    v.elapsed.textContent = wtutil.elapsed(Date.now() - j.started);
    v.stop.disabled = !!j.stopping;
    const total = j.run.dropped + j.run.log.length;
    if (v.lines !== total) {
      const follows = atEnd(v.log);
      let html = '';
      for (let i = Math.max(v.lines, j.run.dropped); i < total; i++) html += lineHTML(j.run.log[i - j.run.dropped], a.root);
      v.log.insertAdjacentHTML('beforeend', html);
      while (v.log.childElementCount > wtutil.LOG_MAX) v.log.firstElementChild.remove();
      v.lines = total;
      if (follows) v.log.scrollTop = v.log.scrollHeight;
    }
    const n = wtutil.narration(j.run.text);
    const say = n.writing ? 'Writing the walkthrough…' : n.line;
    if (v.say.textContent !== say) v.say.textContent = say;
    v.say.classList.toggle('hidden', !say);
  }

  // renderChat shows the chat of the walkthrough the tab shows while the steps list shows a
  // walkthrough of the workspace.
  function renderChat(toEnd = false) {
    if (!chatEl) return;
    const a = active(), P = a && a.pid ? state(a.pid) : null;
    const on = !!(P && S.tour && wtutil.belongs(S.tour, a.root) && P.current);
    chatEl.classList.toggle('hidden', !on);
    if (!on) return;
    if (!chatView) drawChat();
    const v = chatView;
    if (v.pid !== P.pid) { // each workspace keeps its unsent question and its images
      const old = v.pid && states.get(v.pid);
      if (old) old.draft = v.input.value;
      v.input.value = P.draft;
      v.pid = P.pid;
      v.sig = '';
      autosize();
    }
    if (v.tray) v.tray.set(P.images);
    const follows = toEnd || atEnd(v.msgs);
    const talk = chatOf(P), msgs = talk ? talk.msgs : [];
    const sig = msgs.length + ':' + msgs.map(m => m.state).join(',');
    if (sig !== v.sig || talk !== v.talk) {
      v.sig = sig;
      v.talk = talk;
      v.msgs.innerHTML = msgs.map(msgHTML).join('');
    }
    const answers = v.msgs.querySelectorAll('.wt-a');
    msgs.forEach((m, i) => drawAnswer(answers[i], m, P, a.root));
    v.msgs.classList.toggle('hidden', !msgs.length);
    v.grip.classList.toggle('hidden', !msgs.length);
    if (follows) v.msgs.scrollTop = v.msgs.scrollHeight;
    const ctx = wtutil.stepContext(S.tour);
    const loc = ctx && ctx.file ? ` · <code>${esc(basename(ctx.file))}${ctx.lines ? ':' + esc(ctx.lines) : ''}</code>` : '';
    setHTML(v.ctx, ctx ? `Asking about <b>step ${ctx.index + 1}</b>${loc}` : 'Asking about the walkthrough');
    const generating = running(P.gen);
    v.input.disabled = generating;
    v.input.placeholder = generating ? 'Wait for the walkthrough to finish…' : 'Ask about this step…';
    v.send.textContent = P.asking ? 'Stop' : 'Ask';
    v.send.dataset.act = P.asking ? 'stop-ask' : 'send';
    v.send.classList.toggle('primary', !P.asking);
    v.send.title = !P.asking && uploading(v) ? 'Ask once the images uploaded' : '';
    v.send.disabled = P.asking ? !!(P.asking.stopWanted || (P.askJob && P.askJob.stopping)) : generating || (!v.input.value.trim() && !withImages(v)) || uploading(v);
  }

  const stepTip = s => [s.title, s.file && s.file + (s.lines ? ':' + s.lines : '')].filter(Boolean).join(' — ');
  const thumbs = m => (CB.attach ? CB.attach.thumbsHTML(m.images) : '');
  const msgHTML = (m, i) => `<div class="wt-q" data-i="${i}">${m.step ? `<span class="wt-qstep" title="${esc(stepTip(m.step))}">Step ${m.step.index + 1}</span>` : ''}${m.q ? `<span class="wt-qtext">${esc(m.q)}</span>` : ''}${thumbs(m)}</div>`
    + `<div class="wt-a" data-i="${i}"><div class="wt-tools hidden"></div><div class="wt-md"></div><div class="wt-aerr hidden"></div></div>`;

  // drawAnswer shows an answer: while it streams, the tool at work until text comes, then the text
  // so far (an open code fence closed); its code links work.
  const answerShown = new WeakMap();
  function drawAnswer(el, m, P, root) {
    if (!el) return;
    const live = m.state === 'sending' || m.state === 'streaming';
    const md = $('.wt-md', el), tools = $('.wt-tools', el), err = $('.wt-aerr', el);
    const text = live ? wtutil.closeFence(m.a) : m.a;
    const shownAs = text + '\u0001' + (CB.attach ? CB.attach.prefix() : ''); // its images show once the attachments folder is known
    if (answerShown.get(md) !== shownAs) {
      answerShown.set(md, shownAs);
      if (text.trim()) md.replaceChildren(answerDoc(text)); else md.replaceChildren();
      linkRefs(md);
    }
    let toolsHTML = esc(m.tools || '');
    if (live) {
      const log = P.asking === m && P.askJob ? P.askJob.run.log : [];
      const last = log[log.length - 1];
      toolsHTML = m.a ? '' : `<span class="spin"></span>${esc(last ? (last.kind === 'tool' ? wtutil.toolLine(last.name, last.detail, root, last) : last.text) : 'Thinking…')}`;
    }
    setHTML(tools, toolsHTML);
    tools.classList.toggle('hidden', !toolsHTML);
    const problem = m.state === 'error' ? m.error || 'No answer came.' : m.state === 'stopped' ? 'Stopped.' : '';
    if (err.textContent !== problem) err.textContent = problem;
    err.classList.toggle('hidden', !problem);
  }

  function drawChat() {
    chatEl.innerHTML = '<div class="wt-grip hidden" title="Drag to resize the answers; double-click to reset"></div><div class="wt-msgs hidden"></div>'
      + '<div class="wt-ask"><div class="wt-ctx"></div><div class="wt-imgs" aria-label="Images that go with the question"></div>'
      + '<div class="wt-inrow"><textarea class="wt-input" rows="1" spellcheck="false" aria-label="Question about the walkthrough" title="Enter asks, Shift+Enter starts a new line; paste or drop images"></textarea>'
      + '<button class="tbtn primary wt-send" data-act="send">Ask</button></div></div>';
    const v = chatView = { pid: null, sig: '', talk: null, grip: $('.wt-grip', chatEl), msgs: $('.wt-msgs', chatEl), ctx: $('.wt-ctx', chatEl), input: $('.wt-input', chatEl), send: $('.wt-send', chatEl), tray: null };
    if (CB.attach) {
      v.tray = CB.attach.tray($('.wt-imgs', chatEl), { changed: () => renderChat(), input: v.input });
      CB.attach.intercept(v.input, attachImages, { dropOn: chatEl });
    }
    const h = +store.get('wt.chatH', 0) || 0;
    if (h) Object.assign(v.msgs.style, { height: h + 'px', maxHeight: 'none' });
    v.input.addEventListener('keydown', e => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Enter' && !e.shiftKey && !e.altKey) { e.preventDefault(); send(); }
      else if (e.key === 'Escape') { e.preventDefault(); v.input.blur(); focusEditor(); }
      else if (e.key === 'ArrowUp' && !v.input.value) { // the last question again, as in a shell
        const msgs = activeState() ? msgsOf(activeState()) : [], last = msgs[msgs.length - 1];
        if (last) { e.preventDefault(); v.input.value = last.q; autosize(); renderChat(); }
      }
    });
    v.input.addEventListener('input', () => { autosize(); renderChat(); });
    v.grip.addEventListener('mousedown', e => {
      e.preventDefault();
      const y0 = e.clientY, h0 = v.msgs.offsetHeight, max = Math.max(80, (chatEl.parentElement || document.body).clientHeight * 0.75);
      const mv = ev => {
        const nh = Math.round(Math.max(48, Math.min(max, h0 + y0 - ev.clientY)));
        Object.assign(v.msgs.style, { height: nh + 'px', maxHeight: 'none' });
        store.set('wt.chatH', nh);
      };
      const up = () => { removeEventListener('mousemove', mv); removeEventListener('mouseup', up); document.body.style.cursor = ''; };
      addEventListener('mousemove', mv);
      addEventListener('mouseup', up);
      document.body.style.cursor = 'row-resize';
    });
    v.grip.addEventListener('dblclick', () => { Object.assign(v.msgs.style, { height: '', maxHeight: '' }); store.set('wt.chatH', 0); });
  }

  function autosize() {
    const el = chatView && chatView.input;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = Math.min(INPUT_MAX, el.scrollHeight + 2) + 'px';
  }

  // ---- the generation settings' menus

  // menu shows a settings menu at anchor, or hides it when the same one shows already.
  function menu(anchor, kind, items) {
    const m = $('#menu');
    if (menuFirst && !m.classList.contains('hidden') && m.firstElementChild === menuFirst && menuFirst.dataset.wtMenu === kind) {
      hideMenu();
      menuFirst = null;
      return;
    }
    showMenu(anchor, items);
    menuFirst = m.firstElementChild;
    if (menuFirst) menuFirst.dataset.wtMenu = kind;
  }

  // pick changes what the next generation runs with, for this viewer.
  function pick(patch) {
    settings = wtutil.pickWalk(settings, patch);
    store.set('wt.settings', settings);
    render();
  }

  const check = on => `<span class="mcheck">${on ? '✓' : ''}</span>`;

  function agentMenu(anchor) {
    const p = wtutil.walkPick(settings);
    menu(anchor, 'agent', wtutil.AGENTS.map(x => ({
      html: `${check(x === p.agent)}${mark(x)}<span>${esc(wtutil.agentLabel(x))}</span><span class="msub">${x === 'codex' ? 'Codex CLI' : 'Claude Code'}</span>`,
      action: () => { pick({ agent: x }); },
    })));
  }

  function modelMenu(anchor) {
    const p = wtutil.walkPick(settings);
    menu(anchor, 'model', [
      ...wtutil.modelChoices(p.agent, p.model, defaults[p.agent].own).map(c => ({
        html: `${check(c.on)}<span>${esc(c.label)}</span>` + (c.sub ? `<span class="msub">${esc(c.sub)}</span>` : !c.id ? `<span class="msub">${esc(wtutil.agentLabel(p.agent))}'s own</span>` : ''),
        action: () => { pick({ model: c.id }); },
      })),
      'sep', customModel(id => pick({ model: id })),
    ]);
  }

  function effortMenu(anchor) {
    const p = wtutil.walkPick(settings);
    menu(anchor, 'effort', [
      { html: `${check(!p.effort)}<span>Default</span><span class="msub">${esc(wtutil.agentLabel(p.agent))}'s own</span>`, action: () => { pick({ effort: '' }); } },
      'sep',
      ...wtutil.effortsOf(p.agent).map(x => ({ html: `${check(p.effort === x)}<span>${esc(x)}</span>`, action: () => { pick({ effort: x }); } })),
    ]);
  }

  // customModel is the menu item that turns into a box for a model id: Enter takes one
  // (wtutil.modelOf), Esc closes the menu.
  function customModel(take) {
    return {
      html: '<span class="mcheck"></span><span>Custom Model…</span>',
      action: e => {
        const mi = e.currentTarget;
        if (mi.querySelector('input')) return true;
        mi.innerHTML = '<span class="mcheck"></span><input class="wt-model-in" spellcheck="false" autocomplete="off" placeholder="A model id, such as claude-opus-5-5" aria-label="Model id" data-own-keys>';
        const box = mi.querySelector('input');
        box.addEventListener('keydown', ev => {
          if (ev.key === 'Enter') {
            ev.preventDefault();
            const id = wtutil.modelOf(box.value);
            if (id) { hideMenu(); take(id); } else box.classList.add('bad');
          } else if (ev.key === 'Escape') { ev.preventDefault(); hideMenu(); }
        });
        box.addEventListener('input', () => box.classList.remove('bad'));
        box.focus();
        return true;
      },
    };
  }

  // ---- wiring

  const ACTIONS = {
    stop: () => { const P = activeState(); if (P) stop(P.gen); },
    generate: () => { const P = activeState(); if (P) generate(P, !!P.current, P.lastTarget); },
    'generate-view': () => { const P = activeState(); if (P) generate(P, false, P.view); },
    regen: () => { const P = activeState(); if (P) generate(P, true, wtutil.walkTarget(P.current)); },
    changes: () => showChanges(activeState()),
    finish: () => finish(activeState()),
    open: () => { const P = activeState(); if (P) openCurrent(P, true); },
    dismiss: () => { const P = activeState(); if (P) { P.error = ''; P.finishable = false; P.stopped = false; render(); } },
    recheck: () => sync('recheck'),
    'pick-agent': agentMenu,
    'pick-model': modelMenu,
    'pick-effort': effortMenu,
  };

  function open() {
    if (CB.rp) CB.rp.show('walkthrough'); else showBottom('tour');
    return sync('open');
  }

  // answer writes a walkthrough of the code an answer of a question's chat is about ({conversation,
  // answer, topic}: the chat, the answer's message, else its last that came whole, and the question
  // it answers) in the workspace shown, or opens the one written already, and shows the Walkthrough
  // tab following the run. While another runs it says so and writes none: false.
  async function answer({ conversation = '', answer: id = '', topic = '' } = {}) {
    const P = activeState();
    if (!P || !conversation) { toast('Open the question\'s workspace first'); return false; }
    if (CB.rp) CB.rp.show('walkthrough', 'api'); else showBottom('tour');
    if (P.starting || running(P.gen)) { toast(`${busyText(running(P.gen) ? P.gen.target : P.lastTarget)}: wait for it, or stop it`, 6000); return false; }
    await generate(P, false, { mode: wtutil.CODE, conversation, ...(id ? { answer: id } : {}), ...(topic ? { topic } : {}) });
    return true;
  }

  // showChanges shows the walkthrough of the workspace's changes, at its first step, or offers to
  // write it; the walkthrough of code shown before stays, for its answer's Walkthrough to open.
  async function showChanges(P) {
    if (!P) return;
    setView(P, {});
    render();
    await fetchCurrent(P);
    if (P.current) { P.autoLoaded = false; ready(P, true); } else if (S.tour && P.known.has(S.tour.raw)) endTour();
    render();
  }

  // switched shows another workspace's walkthrough state at once and syncs it once the workspace
  // stayed shown for SWITCH_DELAY.
  function switched() {
    render();
    clearTimeout(switchTimer);
    switchTimer = setTimeout(() => { if (shown()) sync('switch'); }, SWITCH_DELAY);
  }

  // tabChanged follows the right panel (or, without one, the bottom panel). The user showing the
  // Walkthrough tab counts as opening it; the app showing it for a walkthrough it loads (via 'api')
  // does not, so a link to a walkthrough generates nothing.
  function tabChanged(tab, via) {
    const opened = tab === 'walkthrough' && lastTab !== 'walkthrough';
    lastTab = tab;
    if (opened) sync(via === 'api' ? 'switch' : 'open'); else render();
  }

  function init() {
    if (!containers()) { console.warn('walkthrough: no place for #wtStatus and #wtChat'); return; }
    settings = wtutil.walkSettings(store.get('wt.settings', null));
    defaults = wtutil.modelDefaults(null);
    statusEl.addEventListener('click', e => {
      const b = e.target.closest('[data-act]');
      if (b && !b.disabled && ACTIONS[b.dataset.act]) ACTIONS[b.dataset.act](b);
    });
    chatEl.addEventListener('click', e => {
      const link = e.target.closest('a.goto');
      if (link) {
        e.preventDefault();
        const P = activeState(), el = link.closest('.wt-a'), m = P && el ? msgsOf(P)[+el.dataset.i] : null;
        gotoRef(link.dataset.goto, m ? m.stepPath : '');
        return;
      }
      const b = e.target.closest('[data-act]');
      if (!b || b.disabled) return;
      if (b.dataset.act === 'send') send();
      else if (b.dataset.act === 'stop-ask') stopAsk(activeState());
    });
    CB.on('rpanel', d => tabChanged((d && d.tab) || null, d && d.via));
    CB.on('bottom', d => { if (!CB.rp) tabChanged(d && d.tab === 'tour' ? 'walkthrough' : d ? d.tab : null); });
    CB.on('project', () => render());
    CB.on('attachments', () => render());
    CB.on('project-loaded', switched);
    CB.on('workspace', switched);
    CB.on('changes', () => {
      if (!shown()) return;
      clearTimeout(recheckTimer);
      recheckTimer = setTimeout(recheck, RECHECK_DELAY);
    });
    addEventListener('focus', () => { if (shown()) recheck(); });
    document.addEventListener('visibilitychange', watching);
    // Another step, walkthrough or the list in the steps pane: the status and the chat follow
    const mo = new MutationObserver(schedule);
    for (const id of ['tSteps', 'tList']) { const el = document.getElementById(id); if (el) mo.observe(el, { childList: true, attributes: true, attributeFilter: ['class'] }); }

    CB.help.push(['Enter / Shift+Enter', 'In the walkthrough question box: ask about the shown step / new line']);
    CB.walk = {
      // open shows the Walkthrough tab, generating the workspace's walkthrough if it has none (not
      // while the dashboard covers the workspace)
      open,
      // generate writes the workspace's walkthrough with the agent, model and effort picked in the tab
      generate: ({ force = false } = {}) => generate(activeState(), force),
      // answer writes a walkthrough of the code an answer of a question's chat is about, {conversation,
      // answer?, topic?}, or opens the one written, and shows it; false while another is being written
      answer,
      // finish has the workspace's run its time limit cut off write the walkthrough from what it read
      finish: () => finish(activeState()),
      // ask asks about the shown step, with images uploaded already ([{path, url, type}]); false when
      // the chat cannot take it now
      ask: (text, images = []) => ask(activeState(), text, images),
      // addImages puts images uploaded already above the question box, for the next question
      addImages,
    };
    lastTab = CB.rp ? (CB.rp.visible() ? CB.rp.active() : null) : (shown() ? 'walkthrough' : null);
    if (shown()) sync('switch');
    else render();
  }

  // start waits for the page when the right panel is not in it yet.
  function start() {
    if ($('#wtStatus') || document.readyState !== 'loading') init();
    else addEventListener('DOMContentLoaded', init, { once: true });
  }

  // wtutil.js loads just before this script; an index.html without it gets it loaded here
  if (typeof wtutil !== 'undefined') start();
  else {
    const sc = Object.assign(document.createElement('script'), { src: 'wtutil.js' });
    sc.onload = start;
    sc.onerror = () => console.error('walkthrough: cannot load wtutil.js');
    document.head.appendChild(sc);
  }
})();
