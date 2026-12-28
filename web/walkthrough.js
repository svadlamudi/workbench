'use strict';
// walkthrough.js: the Walkthrough pane, on the shared pane anatomy (paneutil.js, pane.js, D39): one
// head (the walkthrough's name with its menu, "2 of 4", ‹ ›), the steps as a list (D44: the editor shows each step and its note)
// (a click or Enter moves the editor to a step; J / K, ‹ › and F8 step with it following), the other
// walkthroughs folded under them, #wtStatus between the head and the steps (a run's progress, a
// failed run over the steps it left, the out-of-date notice) and #wtChat below (questions about the
// shown step). Docked bottom or wide, the step's note stands beside the steps. What writes the next
// walkthrough (agent, model, effort) is picked in the Generate… dialog (CB.modal). Opening the tab
// on a workspace without a walkthrough (not while the dashboard covers it) generates one (POST
// /api/walkthrough/generate: a headless claude or codex run on the server, with what the viewer
// picked in Generate…, kept as wt.settings), streams the run's events, and shows the result with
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
  // states: project id → the workspace's walkthrough state (see state). A job is one run on the
  // server, a generation or an answer, followed through its event stream.
  const states = new Map();
  let statusEl = null, chatEl = null;
  let scaler = null, bandEl = null; // the pa-scale tier of the pane, and its band over the steps table (wide)
  let root = null, headEl = null, listEl = null; // the pane (.tp.pa.wk), its head and its steps
  let lastNote = null;   // {raw, step} of the note placed last: the next one slides in from the side it was stepped from
  let noteKeys = -1;     // the step whose note takes the keyboard once it is placed: Back / Next in a note keep J and K stepping
  let zone = null;       // the shown step's note in the editor, under its line: {key, ed, model, id, box, widget, zone, ro}
  const watched = new WeakSet(); // the editors whose change of file places the note again
  let lastTab = null;    // the right panel tab last reported, null while the panel is hidden
  let runView = null;    // the run drawn in #wtStatus and its live parts
  let chatView = null;   // the chat's parts once drawn
  let frame = 0, tickTimer = 0, tickEvery = 0, recheckTimer = 0, switchTimer = 0, watchTimer = 0;
  let settings = null;   // what the viewer generates with (wtutil.walkSettings of wt.settings), once wtutil loaded
  let defaults = null;   // the model each agent's default runs (wtutil.modelDefaults of GET /api/agent/models)
  let defaultsAsked = false;
  let tours = null;      // the saved walkthroughs (GET /api/tours), null until asked
  const deleting = new Set(); // the ids of the saved walkthroughs whose Delete is held: off the lists meanwhile
  const toursShown = () => (tours ? tours.filter(x => !deleting.has(x.id)) : tours);
  let toursAsk = null;
  let logOpen = false;   // What the run did shows under a failed run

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

  // containers builds the pane in #rpWalk on the shared anatomy (paneutil.js, pane.css): the head, the
  // status (#wtStatus), the band (#wkBand, wide), the steps (#tSteps) and at its foot the chat (#wtChat).
  // The pane is a list (D44): a step's note is read in the editor, at its line.
  function containers() {
    const host = $('#rpWalk');
    if (!host || typeof paneutil === 'undefined') return false;
    if (!$('.wk', host)) {
      host.innerHTML = '<div class="tp pa wk"><div class="wk-head" id="wkHead"></div><div id="wtStatus"></div><div class="wk-main pa-body"><div class="pa-scale">'
        + '<div class="wk-band pa-vis" id="wkBand"></div><div class="tp-body wk-list pa-list" id="tSteps" tabindex="-1"></div></div>'
        + '<div class="wk-side"><div id="wtChat"></div></div></div></div>';
      if (window.wordclip) wordclip.watch(host); // a step's words cut where a word ends (wordclip.js)
    }
    root = $('.wk', host);
    [headEl, statusEl, listEl, chatEl, bandEl] = ['#wkHead', '#wtStatus', '#tSteps', '#wtChat', '#wkBand'].map(sel => $(sel, root));
    listEl.setAttribute('data-mo', ''); // drawn without the helper; a step change moves its rows (drawPane)
    // pa-scale (D43): the pane's tier from its own size; short and wide draw the steps as a table
    if (CB.pane && CB.pane.scale && (!scaler || scaler.el !== root)) { if (scaler) scaler.stop(); scaler = Object.assign(CB.pane.scale(root, () => schedule()), { el: root });
      // docked bottom, the table comes and goes inside one tier (short) as the pane crosses 760
      if (typeof ResizeObserver === 'function') { const el = root; new ResizeObserver(() => { if (root === el && table() !== el.hasAttribute('data-table')) schedule(); }).observe(el); }
    }
    chatEl.setAttribute('data-own-keys', ''); // typing a question fires no app shortcut
    return true;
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
      lastTarget: {},     // what it is of (its job's target, wtutil.walkTarget's), which Try again asks for again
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
    else fail(P, 'Cannot start the run: ' + wtutil.errorText(r));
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
    else fail(P, 'Cannot finish the run: ' + wtutil.errorText(r));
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
    if (!d.ok && !d.lost) { fail(P, d.error || 'The run failed.'); P.finishable = !!d.finishable; render(); return; }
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
    if (!P.current || (d.lost && P.current.encoded === j.prev)) { fail(P, d.lost ? LOST : 'The run ended without a walkthrough.'); render(); return; }
    if (early && P.current.encoded === d.encoded) render(); else ready(P, d.ok);
  }

  // toEditor is "a click just goes there" (CB.pane.reveal): the editor out from under a maximized
  // pane and the dashboard, then go.
  const toEditor = go => (CB.pane && CB.pane.reveal ? CB.pane.reveal(go) : ((typeof revealEditor === 'function' && revealEditor()), go ? go() : undefined));

  // ready shows a new walkthrough at once when the tab shows its workspace, unless the steps list
  // shows another walkthrough the user picked there (an older generated one is fine); else the next
  // look at the workspace shows it. A walkthrough of code opens beside the panel, which a question's
  // chat left maximized.
  function ready(P, navigate) {
    const a = active();
    const here = !!a && a.pid === P.pid && S.pid === P.pid && shown();
    if (here && (!S.tour || !wtutil.belongs(S.tour, a.root) || P.known.has(S.tour.raw))) {
      if (navigate && P.current && P.current.mode === wtutil.CODE && CB.rp && CB.rp.maximized()) toEditor(() => openCurrent(P, navigate));
      else openCurrent(P, navigate);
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
    if (images.length) { body.images = images.map(im => im.path); const names = typeof attachutil === 'undefined' ? null : attachutil.imageNames(images); if (names) body.imageNames = names; }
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
    if (typeof revealEditor !== 'function' && dashShown() && CB.ws && a) CB.ws.open(a.root, { activate: true });
    toEditor(() => openFile(r.path, { line: r.a, col: 0, center: true }).then(f => { setMarks(f, [[r.a, r.b]]); revealRange(f, r.a, r.b); recordHistory(true); }).catch(() => {}));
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

  // schedule redraws shortly, once: events come in bursts. A timer, not an animation frame, which a
  // page in the background never gets, so a step taken from the editor's keys still shows.
  function schedule() {
    if (!frame) frame = setTimeout(() => { frame = 0; render(); }, 16);
  }

  function render() {
    if (!statusEl) return;
    renderStatus();
    drawPane();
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

  const PU = paneutil;
  const icon = (name, size = 14) => (CB.icon ? CB.icon(name, size) : PU.ic(name, size));
  // ofHTML names what a run writes a walkthrough of: the workspace a, or the answer about names in it.
  const ofHTML = (about, a) => (about ? `${esc(about)} in <b>${esc(a.name)}</b>` : `<b>${esc(a.name)}</b>`);
  const lineHTML = (l, root) => (l.kind === 'tool'
    ? `<div class="wt-line wt-tool">${esc(wtutil.toolLine(l.name, l.detail, root, l))}</div>`
    : `<div class="wt-line wt-st">${esc(l.text)}</div>`);

  // shownRaw names the walkthrough the pane shows; a failed run's error stays over the one it failed
  // over (errorOver) and goes once another renders.
  const shownRaw = () => { const t = S.tour && (!S.tour.pid || S.tour.pid === S.pid) ? S.tour : null; return t ? t.raw : ''; };
  const fail = (P, text) => { P.error = text; P.errorOver = shownRaw(); failToast(P); };

  // failToast says a failed run over a walkthrough that is open as the app's errors are said (A2-69):
  // a toast with Try again and Copy, the raw failure its tooltip, so the steps keep the pane. Its x is
  // the pane's Dismiss; the failure going (Try again, another walkthrough) takes it away and forgets
  // its record (CB.notify's forget()): it is no longer true, so the notifications do not keep it.
  function failToast(P) {
    dropFailToast(P);
    if (!tourShown()) return;
    const t = CB.notify.fail({ id: 'wt-fail', text: FAIL_OVER, also: P.error, retry: () => ACTIONS.generate() });
    P.errToast = t;
    t.gone.then(why => { if (P.errToast !== t) return; P.errToast = null; if (why === 'dismiss' && P.error) ACTIONS.dismiss(); });
  }
  function dropFailToast(P) { const t = P && P.errToast; if (t) { P.errToast = null; t.forget(); } }
  const FAIL_OVER = 'A new walkthrough was not written';

  function renderStatus() {
    const a = active(), P = a && a.pid ? state(a.pid) : null;
    if (P && running(P.gen)) { drawRun(P.gen, a); return; }
    runView = null;
    setHTML(statusEl, statusHTML(a, P));
  }

  // statusHTML is what stands between the head and the steps: a failed run over the steps it left
  // (pa-err), and the one-line notices (pa-note): stopped, out of date, a walkthrough not opened yet.
  function statusHTML(a, P) {
    if (!a) return '';
    if (P && P.error && P.errorOver !== shownRaw()) { P.error = ''; P.finishable = false; logOpen = false; }
    if (P && !P.error) dropFailToast(P);
    if (!P) return PU.note(`<span class="ld-spin"></span>The walkthrough can start once the ticket session has created <code>${esc(tilde(a.root))}</code>`);
    if (P.starting) return '';
    if (P.error) {
      const by = P.lastPick ? wtutil.agentLabel(P.lastPick.agent) : 'it';
      const acts = (P.finishable ? PU.btn('Finish now', { act: 'finish', tip: `Have ${by} write the walkthrough now from what it has read, in the same conversation` }) : '')
        + PU.btn('Try again', { act: 'generate', tip: 'Start over, with the same agent, model and effort' })
        + (P.lastRun && P.lastRun.log.length ? PU.btn('What the run did', { quiet: true, act: 'log' }) : '') + PU.btn('Dismiss', { quiet: true, act: 'dismiss' });
      // over a walkthrough that is open the failure is a toast (failToast): the steps keep the pane
      if (tourShown() && !logOpen && P.errToast) return '';
      return PU.err({ title: 'Could not generate the walkthrough', why: P.error, actions: acts }) + (logOpen ? runLog(P.lastRun, a.root) : '');
    }
    if (P.stopped) return PU.note('<b>Stopped.</b> No walkthrough was written', PU.btn('Generate…', { act: 'gen-dialog' }) + PU.btn('Dismiss', { quiet: true, act: 'dismiss' }));
    const c = P.current, of = wtutil.walkAbout(P.view);
    if (c) {
      const age = c.generatedAt ? PU.when(c.generatedAt) : '', ageTip = c.generatedAt ? PU.whenTip(c.generatedAt) : '', by = esc(wtutil.runLabel(c)), about = wtutil.walkAbout(c);
      const showing = !!S.tour && S.tour.raw === c.encoded;
      let out = '';
      if (showing && c.stale) {
        const why = `${about ? `The code this walkthrough of ${about} tours changed` : 'The changes in this workspace moved on'} since it was generated${age ? ' ' + age : ''}`;
        out += PU.note(`<span title="${esc(why)}"><b>Out of date</b>${age ? ` · written <span title="${esc(ageTip)}">${esc(age)}</span>` : ''}</span>`, PU.btn('Regenerate…', { act: 'regen-dialog', tip: why }));
      }
      if (!showing) out += PU.note(`<b>${esc((c.tour && c.tour.title) || 'Generated walkthrough')}</b> · ${by}${age ? ` · <span title="${esc(ageTip)}">${esc(age)}</span>` : ''}${c.stale ? ' · out of date' : ''}`, PU.btn('Open', { act: 'open' }));
      if (showing && about) out += PU.note(`Tours ${esc(about)}`, PU.btn(`Walkthrough of ${a.name}`, { quiet: true, act: 'changes', tip: 'Show the walkthrough of the workspace\'s changes. This one stays: Walkthrough under its answer opens it again' }));
      return out + droppedHTML(c);
    }
    if (P.fetchError) return PU.unreached(P.fetchError) ? PU.unreachable({ stale: !!tourShown() }) : PU.err({ title: 'Cannot look for a walkthrough', why: P.fetchError, actions: PU.btn('Try again', { act: 'recheck' }) });
    return '';
  }

  // droppedHTML tells of the steps a walkthrough lost: those still failing their check after the
  // agent's fix, which the server left out.
  function droppedHTML(c) {
    const lines = (Array.isArray(c.dropped) ? c.dropped : []).filter(d => typeof d === 'string' && d);
    return lines.length ? PU.note(`<span title="${esc(lines.map(l => 'Dropped ' + l).join('\n'))}"><b>${lines.length} step${lines.length === 1 ? '' : 's'} dropped:</b> ${esc(lines.join(', '))}</span>`) : '';
  }

  const runLog = (run, root) => (run && run.log.length ? `<div class="wt-log wk-log">${run.log.map(l => lineHTML(l, root)).join('')}</div>` : '');

  // drawRun shows a running generation: what it writes, its elapsed time and Stop on one line, the
  // progress lines (appended, so a scrolled-back list stays put) and the model's last words.
  function drawRun(j, a) {
    if (!runView || runView.job !== j) {
      drawn.delete(statusEl);
      statusEl.innerHTML = '<div class="wt-run"><div class="wt-run-head pa-note"><span class="wt-run-title t"></span><span class="wt-elapsed pa-q"></span>'
        + '<button class="tp-btn" data-act="stop" title="Stop the run">Stop</button></div><div class="wt-log"></div><div class="wt-say hidden"></div></div>';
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

  // ---- the pane: one head, the steps as a list (D44), the other walkthroughs folded

  // loadTours reads the saved walkthroughs (GET /api/tours) for the head's menu and the fold.
  function loadTours() {
    if (toursAsk || typeof api !== 'function') return toursAsk;
    toursAsk = api('tours').then(t => { tours = Array.isArray(t) ? t : []; }).catch(() => { tours = tours || []; }).finally(() => { toursAsk = null; schedule(); });
    return toursAsk;
  }

  // table reports whether the steps are a table with columns (D44): the pane's own tier is short or
  // wide (760 and wider; pa-scale, D43). band: the wide tier draws the visual band over the table.
  // the table needs its five columns' width: a docked-bottom pane under 760 keeps the rows
  const table = () => !!root && !!scaler && PU.colsAt(scaler.tier()) && root.getBoundingClientRect().width >= PU.TIER.cols;
  const band = () => !!root && !!scaler && scaler.tier() === 'wide';
  // mine is the walkthrough the pane shows steps of: app.js's, while it is the shown workspace's project's.
  const tourShown = () => (S.tour && (!S.tour.pid || S.tour.pid === S.pid) ? S.tour : null);
  const noteHTML = st => (st.note ? (typeof renderMarkdown === 'function' ? renderMarkdown(st.note) : `<p>${esc(st.note)}</p>`) : '<p class="tp-dim">No notes for this step.</p>');
  const stepTitle = (st, i) => st.title || wtutil.stepLoc(st) || 'Step ' + (i + 1);
  const stepWhere = st => (st.rel ? st.rel + (st.lines ? ':' + st.lines : '') : '');

  function headHTML(a, P, t) {
    if (!a) return '';
    const busy = P && (P.starting || running(P.gen));
    const word = !busy ? '' : P.starting === 'finish' || (P.gen && P.gen.finish && !P.starting) ? 'Finishing' : P.current ? 'Regenerating' : 'Generating';
    if (!t) return busy || (P && P.opening) ? PU.head({ key: 'Walkthrough', ui: true, status: word || 'Opening', tone: 'prog' }) : '';
    const m = wtutil.headModel(t), c = P && P.current && P.current.encoded === t.raw ? P.current : null;
    const nav = (act, ico, tip, on) => `<button class="pa-ib" data-pa="${act}" title="${tip}" aria-label="${tip}"${on ? '' : ' disabled'}>${PU.ic(ico, 14)}</button>`;
    const made = c && c.generatedAt ? ` · ${wtutil.runLabel(c)} · ${PU.whenTip(c.generatedAt)}` : '';
    // no count here: the list's selected row says which step, so the chevrons name where they go
    return PU.head({ key: m.title, ui: true, menu: true, act: 'walks', tip: `${m.title}${made}`, chip: '', status: word, tone: 'prog',
      right: `<span class="pa-q wk-nav" role="group" aria-label="${esc(m.label)}">${nav('prev', 'chevl', esc(m.prevTip), m.prev)}${nav('next', 'chevr', esc(m.nextTip), m.next)}</span>` });
  }

  // stepsHTML are the steps, a list at every tier (D44): rows with the picked step's one short line
  // of its note under it (narrow, medium), or a table with a header line: pin | Step | Where | Repo |
  // Note (its first sentence, whole: the column cuts it only where it truly runs out of room). The
  // whole note is read in the editor.
  function stepsHTML(t, wide) {
    const cell = (cls, text) => `<span class="wk-c ${cls}">${esc(text)}</span>`;
    const body = t.steps.map((st, i) => {
      const tone = wtutil.stepState(t, i), on = i === t.step, short = wtutil.shortNote(st.note, Infinity), tip = [stepWhere(st), short].filter(Boolean).join('\n');
      if (!wide) {
        return PU.row({ id: 's' + i, st: tone === 'ok' ? 'ok' : 'open', glyph: PU.num(i + 1, tone), text: stepTitle(st, i), ev: esc(wtutil.stepLoc(st)), tip, data: { step: i }, cls: on ? 'sel' : '' })
          + (on && short ? `<div class="tp-sub wk-sub" title="${esc(short)}">${esc(short)}</div>` : '');
      }
      return `<div class="pa-row wk-tr${on ? ' sel' : ''}" data-st="${tone === 'ok' ? 'ok' : 'open'}" data-id="s${i}" data-step="${i}"><button class="tp-cr" data-pa="row" title="${esc(tip)}">${PU.num(i + 1, tone)}`
        + `<span class="tp-tx">${esc(stepTitle(st, i))}</span>${cell('wk-cw', stepWhere(st))}${cell('wk-cr', wtutil.stepRepo(st))}${cell('wk-cn tp-sub', short)}</button></div>`;
    }).join('');
    return wide ? `<div class="wk-th"><span></span><span>Step</span><span>Where</span><span>Repo</span><span>Note</span></div>${body}` : body;
  }

  // bandHTML is the wide tier's band over the table: the steps as segments. The picked step is the
  // table's selected row, said there alone (the head carries no count).
  function bandHTML(t) {
    const segs = t.steps.map((x, i) => ({ id: i, state: i === t.step ? 'run' : wtutil.stepState(t, i) === 'ok' ? 'ok' : 'open', tip: `${i + 1} · ${stepTitle(x, i)}` }));
    return PU.seg(segs, 'data-seg-step');
  }

  const tourRow = x => PU.row({ id: 't' + (x.id || x.encoded), st: 'none', text: x.title || 'Walkthrough', data: { tour: x.encoded }, tip: `${x.title} · ${projectName(x.project)}`,
    ev: esc(`${x.steps} step${x.steps === 1 ? '' : 's'}${x.created ? ' · ' + PU.when(x.created) : ''}`) });

  function othersHTML(t, pid) {
    const list = wtutil.otherTours(toursShown(), t.raw, pid);
    return list.length ? PU.fold('Other walkthroughs', String(list.length), { open: !!store.get('wt.others', false), id: 'others', body: list.map(tourRow).join('') }) : '';
  }

  // emptyHTML is the empty state that teaches (D39): how a walkthrough comes, and the one grey button.
  function emptyHTML(of) {
    const tr = (k, html) => `<div class="tr"><span class="tk">${k}</span><span>${html}</span></div>`;
    return `<div class="pa-empty"><div class="eh">${of ? `No walkthrough of ${esc(of)} yet` : 'No walkthrough yet'}</div>`
      + tr(icon('bot'), 'Ask the agent: <b>walk me through this change</b>') + tr(icon('terminal'), '<code>workbench tour &lt; tour.json</code> adds one') + tr(icon('link'), 'A <b>#tour=</b> link opens here')
      + `<div class="tp-btns">${PU.btn('Generate…', { act: 'gen-dialog' })}</div><p class="tnote">A walkthrough is a few stops in the code, each with a note. J and K step; the editor follows and shows the note at its line.</p></div>`;
  }

  // hidesEditor says the pane is maximized over the editor, so the hint names what Enter does instead.
  const hidesEditor = () => { const slot = root && root.closest('[data-slot], #rpanel, #bpanel'); return !!root && !!CB.panes && !!CB.panes.maximized && (CB.panes.maximized('right') || CB.panes.maximized('bottom') || CB.panes.maximized('left')) && !!slot && slot.getClientRects().length > 0; };
  function listHTML(a, P, t, wide) {
    if (!a && booting()) return CB.pane ? PU.loading({ waited: CB.pane.waiting('walk-boot', drawPane).waited() }) : '';
    if (CB.pane) CB.pane.answered('walk-boot');
    if (!a) return PU.empty({ title: 'No workspace here', rows: [{ icon: 'file', text: 'Open a workspace to see its walkthrough' }] });
    if (t) return stepsHTML(t, wide) + othersHTML(t, a.pid) + `<p class="wk-hint">${hidesEditor() ? 'J and K step; Enter shows the step in the editor, with its note at its line.' : 'J and K step; the editor follows and shows the note at its line.'}</p>`;
    if (!P) return '';
    if (P.starting || running(P.gen) || P.opening) return P.error ? '' : PU.skeleton();
    // a first look's skeleton comes after LOADING_AFTER (the one answer state): a fast answer never flashes it
    if (!P.checked && !P.fetchError) {
      if (!P.lookSince) { P.lookSince = Date.now(); setTimeout(drawPane, PU.LOADING_AFTER + 20); }
      return P.error || Date.now() - P.lookSince < PU.LOADING_AFTER ? '' : PU.skeleton();
    }
    const list = wtutil.otherTours(toursShown(), '', a.pid), here = list.filter(x => x.project === a.pid), other = list.filter(x => x.project !== a.pid);
    const saved = (here.length ? PU.sectionHead('This workspace', here.length) + here.map(tourRow).join('') : '') + (other.length ? PU.sectionHead('Other workspaces', other.length) + other.map(tourRow).join('') : '');
    // under the saved ones Generate… keeps its place, off with why, while a walkthrough of these
    // changes exists or the last run failed (w127e): the notice above offers Open, Regenerate… or Try again
    const genWhy = P.current ? 'A walkthrough of these changes exists: Open it above, or Regenerate… once it is out of date' : P.error ? 'The last run failed: Try again above' : P.fetchError ? 'Cannot look for a walkthrough: Try again above' : '';
    if (genWhy) return saved ? saved + `<div class="wk-more">${PU.btn('Generate…', { act: 'gen-dialog', disabled: true, tip: genWhy })}</div>` : saved;
    return saved ? saved + `<div class="wk-more">${PU.btn('Generate…', { act: 'gen-dialog' })}</div>` : emptyHTML(wtutil.walkAbout(P.view));
  }

  // drawBand draws the steps' band: the same segments again only take their new state and tip, so
  // a step change eases their colours (pane.css's transition on .tp-segi) instead of swapping them
  function drawBand(html) {
    if (drawn.get(bandEl) === html) return;
    const segs = [...bandEl.querySelectorAll('.tp-segi')], t = document.createElement('template');
    t.innerHTML = html;
    const now = [...t.content.querySelectorAll('.tp-segi')];
    if (!segs.length || segs.length !== now.length || t.content.children.length !== bandEl.children.length) { setHTML(bandEl, html); return; }
    now.forEach((n, i) => { for (const a of n.getAttributeNames()) if (segs[i].getAttribute(a) !== n.getAttribute(a)) segs[i].setAttribute(a, n.getAttribute(a)); });
    drawn.set(bandEl, html);
  }

  // listKey keys the list's children: a row by its id, a step's short line by the row it is under, a
  // fold (Other walkthroughs) by its name
  const listKey = c => (c.classList.contains('wk-sub') ? 'sub:' + (c.previousElementSibling ? c.previousElementSibling.dataset.id : '') : c.dataset.id || (c.dataset.fold ? 'fold:' + c.dataset.fold : '') || (c.classList.contains('wk-hint') ? 'hint' : ''));
  let listShown = null; // the walkthrough and step the list was drawn for
  let listPid = ''; // the workspace's project the list was drawn for

  // booting says no workspace is known yet because the page has not loaded: until CB.boot.done and an
  // inventory after it, no workspace is loading (nothing under 300ms, then the skeleton), not "No
  // workspace here" (the one answer state)
  let invAnswered = false;
  const booting = () => !!CB.boot && !(CB.boot.done && (invAnswered || !CB.inventory));

  // drawPane draws the head, the band and the steps: a list whose picked row is the step the editor
  // shows; the focus stays on the row it was on. The step's note is placed in the editor (syncNote).
  function drawPane() {
    if (!root) return;
    const a = active(), P = a && a.pid ? state(a.pid) : null, t = tourShown(), wide = table();
    if (wide && t) root.setAttribute('data-table', ''); else root.removeAttribute('data-table');
    setHTML(headEl, headHTML(a, P, t));
    drawBand(t && band() ? bandHTML(t) : '');
    const html = listHTML(a, P, t, wide);
    if (drawn.get(listEl) !== html) {
      const at = document.activeElement, had = !!at && listEl.contains(at), row = had && at.closest('.pa-row'), id = row ? row.dataset.id : '';
      const shown = t ? { raw: t.raw, step: t.step, wide } : null, was = listShown, pid = (a && a.pid) || '', here = pid === listPid;
      listShown = shown;
      listPid = pid;
      // a step change in the walkthrough shown (MO-flows-7): the rows stay where they are or slide
      // over, the old step's short line leaves and the new one's comes in (CB.motion.list); a
      // walkthrough that comes where none showed, in the same workspace (one written arriving, one
      // opened from the list), brings its rows in the same way; any other draw (a first, another
      // workspace, another walkthrough, the table at a new tier) only changes
      const step = shown && was && was.raw === shown.raw && was.wide === shown.wide && was.step !== shown.step;
      const M = CB.motion && (step || (shown && !was && here)) ? CB.motion : null;
      if (M) M.list(listEl, () => setHTML(listEl, html), listKey); else setHTML(listEl, html);
      if (CB.motion) CB.motion.seen(listEl); // drawn: what changes in it next is no first paint
      if (had) {
        const to = (id && listEl.querySelector(`.pa-row[data-id="${CSS.escape(id)}"] > .tp-cr`)) || listEl.querySelector('.pa-row.sel > .tp-cr') || listEl;
        to.focus({ preventScroll: true });
      }
      const lit = listEl.querySelector('.pa-row.sel');
      if (lit && lit.scrollIntoView) lit.scrollIntoView({ block: 'nearest' });
    }
    if (CB.pane) CB.pane.busy(root, !!P && (!!P.starting || running(P.gen) || !!P.opening));
    syncNote();
  }

  // ---- the step's note in the editor (D44): under the step's last line, with Next and Ask

  // dropNote takes the note out of its editor; gone: its editor's file changed, the view zone went with it.
  function dropNote(gone = false) {
    const z = zone;
    if (!z) return;
    zone = null;
    if (z.ro) z.ro.disconnect();
    try {
      if (!gone) z.ed.changeViewZones(acc => acc.removeZone(z.id));
      z.ed.removeOverlayWidget(z.widget);
    } catch (_) { /* the editor went with its group */ }
    z.box.remove();
  }

  // layNote lines the note's box up with the code and gives its view zone the box's height.
  function layNote(z) {
    if (zone !== z) return;
    const L = z.ed.getLayoutInfo(), left = L.width - L.contentLeft < 420 ? 8 : L.contentLeft;
    z.box.style.left = left + 'px';
    z.box.style.width = Math.max(160, Math.min(760, L.width - left - (L.verticalScrollbarWidth || 0) - 16)) + 'px';
    const h = z.box.offsetHeight;
    if (!h) return;
    if (h + 6 !== z.zone.heightInPx) { z.zone.heightInPx = h + 6; z.ed.changeViewZones(acc => acc.layoutZone(z.id)); }
    showNote(z, h + 6);
  }
  // showNote brings a note just placed into view with the first line of its code, once.
  function showNote(z, h) {
    if (z.seen || !z.ed.getTopForLineNumber || !z.ed.setScrollTop) return;
    const first = z.zone.afterLineNumber + 1, codeTop = z.ed.getTopForLineNumber(first), line = z.ed.getTopForLineNumber(first + 1) - codeTop || 18;
    const to = wtutil.noteScroll({ noteTop: codeTop - h, codeBottom: codeTop + line, scrollTop: z.ed.getScrollTop(), height: z.ed.getLayoutInfo().height });
    if (to != null) z.ed.setScrollTop(to);
  }

  // placeNote puts step i's note in ed under line after (from 1; 0 is the file's top), which is over
  // the step's code (wtutil.noteLine): an overlay box over an empty view zone, as review.js places a
  // comment thread. Its header is the step's title alone: the gutter's badge numbers it and the pane
  // says where it is among the steps. Once the box has its height the editor is scrolled, if it must
  // be, so the note and the first line of its code both show (wtutil.noteScroll).
  function placeNote(ed, t, i, after, key) {
    const st = t.steps[i], box = document.createElement('div'), spacer = document.createElement('div');
    box.className = 'cb-wn';
    box.style.top = '-100000px';
    box.dataset.step = String(i);
    box.tabIndex = -1;
    const m = wtutil.noteModel(t, { ask: canAsk() }), dir = lastNote && lastNote.raw === t.raw && lastNote.step !== i ? (i > lastNote.step ? ' fwd' : ' back') : '';
    lastNote = { raw: t.raw, step: i };
    const btn = b => `<button class="cb-wn-b${b.quiet ? ' quiet' : ''}" data-wn="${b.id}" title="${esc(b.tip)}"${b.on ? '' : ' disabled'}>${esc(b.label)}<kbd>${b.key}</kbd></button>`;
    box.innerHTML = `<div class="cb-wn-in${dir}"><div class="cb-wn-h"><b>${esc(stepTitle(st, i))}</b></div><div class="wk-md">${noteHTML(st)}</div>`
      + `<div class="cb-wn-btns">${m.buttons.map(btn).join('')}</div></div>`;
    if (typeof colorFences === 'function') colorFences(box);
    const z = { key, ed, model: ed.getModel(), box, id: null, widget: { getId: () => 'cb.walk.note', getDomNode: () => box, getPosition: () => null } };
    // Monaco's keys stop at the box but the two of its buttons; a wheel over it scrolls the code
    const run = how => { if (how === 'ask') askAbout(i); else if (how) stepTo(i + (how === 'next' ? 1 : -1), { focus: true }); };
    box.addEventListener('keydown', e => {
      const how = e.ctrlKey || e.metaKey || e.altKey ? '' : { j: 'next', k: 'back', c: m.ask ? 'ask' : '' }[e.key.toLowerCase()] || '';
      if (how) { e.preventDefault(); run(how); }
      else if (e.key === 'Escape') { e.preventDefault(); focusEditor(); }
      e.stopPropagation();
    });
    box.addEventListener('wheel', e => { if (!e.ctrlKey && !e.metaKey && ed.delegateScrollFromMouseWheelEvent) ed.delegateScrollFromMouseWheelEvent(e); }, { passive: false });
    box.addEventListener('mousedown', e => e.stopPropagation());
    box.addEventListener('click', e => {
      const link = e.target.closest('a.goto'), b = e.target.closest('[data-wn]');
      if (link) { e.preventDefault(); gotoTarget(link.dataset.goto); } else if (b && !b.disabled) run(b.dataset.wn);
    });
    ed.addOverlayWidget(z.widget);
    z.zone = { afterLineNumber: after, heightInPx: 1, domNode: spacer, onDomNodeTop: top => { box.style.top = top + 'px'; } };
    ed.changeViewZones(acc => { z.id = acc.addZone(z.zone); });
    zone = z;
    layNote(z);
    // stepped to from a note: the keyboard goes to this one, where J and K step (in the code they would type)
    if (noteKeys === i) { noteKeys = -1; box.focus({ preventScroll: true }); }
    if (typeof ResizeObserver !== 'undefined') { z.ro = new ResizeObserver(() => layNote(z)); z.ro.observe(box); }
    setTimeout(() => layNote(z), 50);
    setTimeout(() => { layNote(z); z.seen = true; }, 320); // after the step's own reveal settled
    if (watched.has(ed)) return;
    watched.add(ed);
    if (ed.onDidChangeModel) ed.onDidChangeModel(() => { if (zone && zone.ed === ed) dropNote(true); setTimeout(syncNote, 0); });
    if (ed.onDidLayoutChange) ed.onDidLayoutChange(() => { if (zone && zone.ed === ed) layNote(zone); });
  }

  // syncNote keeps the shown step's note in the editor that shows the step's file, and nowhere else:
  // it goes when the step changes, the walkthrough closes or the editor shows another file. ed is the
  // editor to use instead of the one the tab groups name (the tests' own).
  function syncNote(ed = null) {
    const t = tourShown(), st = t && t.steps[t.step];
    if (!ed) ed = st && st.path && CB.groups && CB.groups.editorFor ? CB.groups.editorFor(st.path) : null;
    const model = ed && ed.getModel ? ed.getModel() : null, key = model ? `${t.raw}:${t.step}:${canAsk() ? 'ask' : ''}` : '';
    if (zone && (zone.key !== key || zone.ed !== ed || zone.model !== model)) dropNote(zone.ed.getModel() !== zone.model);
    if (key && !zone) placeNote(ed, t, t.step, Math.min(wtutil.noteLine(st.ranges), model.getLineCount ? model.getLineCount() : Infinity), key);
    return !!zone;
  }

  // stepTo shows a step in the editor, out from under the dashboard and a maximized pane. With focus
  // (Back, Next, J or K in a note) the keyboard goes to the step's note once it is placed, so J and K
  // keep stepping and never type into the code; until then, and with no note, the editor has it.
  function stepTo(i, { focus = false, reveal = true } = {}) {
    const t = S.tour;
    if (!t) return;
    i = Math.max(0, Math.min(t.steps.length - 1, i));
    noteKeys = focus ? i : -1;
    const shown = reveal ? toEditor(() => goStep(i)) : goStep(i);
    if (!focus) return;
    const take = () => { if (zone && zone.box.dataset.step === String(i)) { noteKeys = -1; zone.box.focus({ preventScroll: true }); } else focusEditor(); };
    take();
    Promise.resolve(shown).then(() => { if (S.tour === t && t.step === i && !document.querySelector('.modal')) take(); });
  }

  // act runs what wtutil.stepAct says a gesture does.
  function act(how, i = -1, e = null) {
    const t = tourShown();
    if (!t) return false;
    const r = wtutil.stepAct({ step: t.step, n: t.steps.length }, how, i);
    if (r.go != null) { stepTo(r.go, { focus: !!r.focus }); drawPane(); return true; }
    if (r.leave) { focusEditor(); return true; }
    return how === 'next' || how === 'prev';
  }

  // pickTour shows a saved walkthrough's steps; the editor stays where it is.
  const pickTour = x => { if (x) loadTour(x.encoded, 0, false); };
  const tourOf = el => (tours || []).find(x => x.encoded === el.dataset.tour) || null;

  // deleteTour deletes a saved walkthrough (DELETE /api/tours), a hold (CB.notify) with no question:
  // it leaves the lists at once and comes back on Undo or a refusal.
  async function deleteTour(x) {
    if (deleting.has(x.id)) return;
    deleting.add(x.id);
    schedule();
    const title = x.title || 'Walkthrough';
    await CB.notify.hold({ text: `Deleting the walkthrough “${title}”`, failed: 'Not deleted', done: `Deleted the walkthrough “${title}”`, undone: 'it stays', commit: { method: 'DELETE', url: '/api/tours?id=' + encodeURIComponent(x.id) } });
    deleting.delete(x.id);
    loadTours();
  }

  // askAbout takes the question box to a step: the chat asks about the step the editor shows.
  function askAbout(i) {
    const t = tourShown();
    if (!canAsk()) return;
    if (t && i >= 0 && i !== t.step) stepTo(i);
    renderChat();
    if (chatView) chatView.input.focus({ preventScroll: true });
  }
  // canAsk says the walkthrough shown has a conversation to ask: the workspace's own, generated here.
  // A saved or linked one has none, so Ask is offered nowhere for it.
  function canAsk() {
    const a = active(), P = a && a.pid ? state(a.pid) : null;
    return !!(P && S.tour && wtutil.belongs(S.tour, a.root) && P.current && chatOf(P));
  }

  const mi = (label, hint, action, title = '') => ({ html: `<span class="mcheck"></span><span>${esc(label)}</span>${hint ? `<span class="mhint">${esc(hint)}</span>` : ''}`, title, action });

  // rowMenu is a row's ⋯, which a right click opens too: a step's, or a saved walkthrough's.
  function rowMenu(el) {
    if (el.dataset.tour) { const x = tourOf(el); return x ? [mi('Open', '↵', () => pickTour(x)), mi('Delete', '', () => deleteTour(x), 'Deletes it (5 s to undo)')] : []; }
    const i = +el.dataset.step;
    return [mi('Show in editor', 'O', () => stepTo(i)), ...(canAsk() ? [mi('Ask about this step', 'C', () => askAbout(i))] : [])];
  }

  // walksMenu is the head's menu, after the walkthrough's name: the saved walkthroughs, and Generate….
  function walksMenu(anchor) {
    const P = activeState(), a = active(), t = tourShown();
    const items = wtutil.otherTours(toursShown(), '', a ? a.pid : '').map(x => ({ html: `${check(!!t && t.raw === x.encoded)}<span>${esc(x.title || 'Walkthrough')}</span><span class="mhint">${x.steps} step${x.steps === 1 ? '' : 's'}${x.created ? ` · ${esc(PU.when(x.created))}` : ''}</span>`,
      title: [x.title || 'Walkthrough', x.created ? `Saved ${PU.whenTip(x.created)}` : ''].filter(Boolean).join('\n'), action: () => pickTour(x) }));
    if (items.length && P) items.push('sep');
    if (P) items.push(mi(P.current ? 'Regenerate…' : 'Generate…', '', () => genDialog(P.current ? 'regen' : 'view')));
    if (P && a && wtutil.walkAbout(P.view)) items.push(mi(`Walkthrough of ${a.name}'s changes`, '', () => showChanges(P)));
    showMenu(anchor, items);
  }

  // paneMenu is the pane's actions in its slot head's ⋯: no key refreshes, Refresh is here.
  function paneMenu() {
    const P = activeState(), t = tourShown(), items = [];
    if (P && running(P.gen)) items.push(mi('Stop the run', '', () => stop(P.gen)));
    else if (P) items.push(mi(P.current ? 'Regenerate…' : 'Generate…', '', () => genDialog(P.current ? 'regen' : 'view')));
    if (t && typeof copyLink === 'function') items.push(mi('Copy link', '', () => copyLink(), 'A link to this walkthrough at its step'));
    if (t) items.push(mi('Close walkthrough', '', () => endTour(), 'Show the saved walkthroughs'));
    items.push(mi('Refresh', '', () => { loadTours(); sync('recheck'); }, 'Look again for the workspace\'s walkthrough'));
    return items;
  }

  const check = on => `<span class="mcheck">${on ? '✓' : ''}</span>`;

  // ---- Generate…: the one dialog (CB.modal) holds what writes the walkthrough

  // pick changes what the next generation runs with, for this viewer.
  function pick(patch) {
    settings = wtutil.pickWalk(settings, patch);
    store.set('wt.settings', settings);
  }

  // genDialog asks which agent, model and effort write the walkthrough, then starts the run: kind is
  // regen (the one shown, anew), view (of what the tab shows) or generate (what the last run wrote).
  function genDialog(kind = 'view') {
    const P = activeState(), a = active();
    if (!P || !a) return;
    if (P.starting || running(P.gen)) { toast('A walkthrough is being written: wait for it, or stop it'); return; }
    const old = document.querySelector('.modal.wk-gen');
    if (old) old.remove();
    const back = document.getElementById('modalBack'), opener = document.activeElement;
    const again = kind === 'regen' && !!P.current;
    const m = document.createElement('div');
    m.className = 'modal dash-new wk-gen';
    for (const [k, v] of [['data-own-keys', ''], ['role', 'dialog'], ['aria-modal', 'true'], ['aria-labelledby', 'wkGenHead']]) m.setAttribute(k, v);
    m.innerHTML = `<div class="form"><h2 id="wkGenHead">${again ? 'Regenerate the walkthrough' : 'Generate a walkthrough'}</h2>`
      + '<div class="dn-field"><label for="wkAgent">Agent</label><select id="wkAgent"></select></div>'
      + '<div class="dn-field"><label for="wkModel">Model</label><select id="wkModel"></select><input id="wkModelId" class="wm-mono hidden" spellcheck="false" autocomplete="off" placeholder="A model id" aria-label="Model id"></div>'
      + '<div class="dn-field"><label for="wkEffort">Effort</label><select id="wkEffort"></select></div>'
      + `<div class="row-btns"><button type="button" class="btn cancel">Cancel</button><button type="button" class="btn primary ok">${again ? 'Regenerate' : 'Generate'}</button></div></div>`;
    document.body.appendChild(m);
    if (back) back.classList.remove('hidden');
    const [agentEl, modelEl, idEl, effortEl, ok] = ['#wkAgent', '#wkModel', '#wkModelId', '#wkEffort', '.ok'].map(sel => m.querySelector(sel));
    const opt = (v, label, on) => `<option value="${esc(v)}"${on ? ' selected' : ''}>${esc(label)}</option>`;
    let custom = false;
    const fill = () => {
      const p = wtutil.walkPick(settings);
      agentEl.innerHTML = wtutil.AGENTS.map(x => opt(x, wtutil.agentLabel(x), x === p.agent)).join('');
      modelEl.innerHTML = wtutil.modelChoices(p.agent, p.model, defaults[p.agent].own).map(c => opt(c.id, c.label + (c.sub ? ` (${c.sub})` : ''), c.on && !custom)).join('') + opt('+', 'Custom model…', custom);
      effortEl.innerHTML = opt('', 'Default', !p.effort) + wtutil.effortsOf(p.agent).map(x => opt(x, wtutil.effortLabel(x), p.effort === x)).join('');
      idEl.classList.toggle('hidden', !custom);
      ok.disabled = custom && !wtutil.modelOf(idEl.value);
    };
    const close = () => {
      m.remove();
      if (back && ![...document.querySelectorAll('.modal')].some(x => x.getClientRects().length > 0)) { back.classList.add('hidden'); back.onclick = null; }
      if (opener && document.contains(opener) && opener.focus) opener.focus({ preventScroll: true });
    };
    agentEl.onchange = () => { custom = false; pick({ agent: agentEl.value }); fill(); };
    modelEl.onchange = () => { custom = modelEl.value === '+'; if (!custom) pick({ model: modelEl.value }); fill(); if (custom) idEl.focus(); };
    idEl.oninput = () => { ok.disabled = !wtutil.modelOf(idEl.value); };
    effortEl.onchange = () => { pick({ effort: effortEl.value }); fill(); };
    ok.onclick = () => {
      if (custom) { const id = wtutil.modelOf(idEl.value); if (!id) return; pick({ model: id }); }
      close();
      if (kind === 'regen' && P.current) generate(P, true, wtutil.walkTarget(P.current));
      else if (kind === 'generate') generate(P, !!P.current, P.lastTarget);
      else generate(P, false, P.view);
    };
    m.querySelector('.cancel').onclick = close;
    if (back) back.onclick = close;
    m.addEventListener('keydown', e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } });
    fill();
    const about = wtutil.walkAbout(kind === 'regen' && P.current ? P.current : P.view);
    if (CB.modal) CB.modal.adopt(m, { size: 's', icon: 'route', sub: about ? `${about} in ${a.name}` : `${a.name} · from the workspace's changes` });
    ok.focus();
  }

  // renderChat shows the chat of the walkthrough the tab shows while the steps list shows a
  // walkthrough of the workspace.
  function renderChat(toEnd = false) {
    if (!chatEl) return;
    const a = active(), P = a && a.pid ? state(a.pid) : null;
    const on = canAsk();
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
      toolsHTML = m.a ? '' : `<span class="ld-spin"></span>${esc(last ? (last.kind === 'tool' ? wtutil.toolLine(last.name, last.detail, root, last) : last.text) : 'Thinking…')}`;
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

  // ---- wiring

  const ACTIONS = {
    stop: () => { const P = activeState(); if (P) stop(P.gen); },
    generate: () => { const P = activeState(); if (P) generate(P, !!P.current, P.lastTarget); },
    'generate-view': () => { const P = activeState(); if (P) generate(P, false, P.view); },
    regen: () => { const P = activeState(); if (P) generate(P, true, wtutil.walkTarget(P.current)); },
    changes: () => showChanges(activeState()),
    finish: () => finish(activeState()),
    open: () => { const P = activeState(); if (P) openCurrent(P, true); },
    dismiss: () => { const P = activeState(); if (P) { P.error = ''; P.finishable = false; P.stopped = false; logOpen = false; render(); } },
    recheck: () => sync('recheck'),
    retry: () => sync('recheck'),
    'gen-dialog': () => genDialog('view'),
    'regen-dialog': () => genDialog('regen'),
    log: () => { logOpen = !logOpen; render(); },
    prev: () => { const t = tourShown(); if (t) stepTo(t.step - 1); },
    next: () => { const t = tourShown(); if (t) stepTo(t.step + 1); },
    ask: b => { const t = tourShown(); if (t) askAbout(b && b.dataset.step != null ? +b.dataset.step : t.step); },
    walks: b => walksMenu(b),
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
    if (opened) { loadTours(); sync(via === 'api' ? 'switch' : 'open'); } else render();
  }

  function init() {
    if (!containers()) { console.warn('walkthrough: no #rpWalk, or no paneutil.js'); return; }
    settings = wtutil.walkSettings(store.get('wt.settings', null));
    defaults = wtutil.modelDefaults(null);
    root.addEventListener('click', e => {
      if (e.target.closest('#wtChat')) return;
      const link = e.target.closest('a.goto');
      if (link) { e.preventDefault(); toEditor(() => gotoTarget(link.dataset.goto)); return; }
      const seg = e.target.closest('[data-seg-step]');
      if (seg) { stepTo(+seg.dataset.segStep); return; }
      const b = e.target.closest('[data-pa], [data-act]'), name = b && (b.dataset.pa || b.dataset.act);
      if (b && !b.disabled && ACTIONS[name]) ACTIONS[name](b);
    });
    // The steps are the shared row (CB.pane.rows), and a list (D44): a click or Enter moves the editor
    // to the step (a preview tab) and takes a maximized pane back to its slot, J / K step with the
    // editor following, Esc returns to the editor, a right click is the row's ⋯.
    if (CB.pane) CB.pane.rows(root, {
      row: '.pa-row',
      skip: e => !!e.target.closest('#wtChat'),
      open: (el, e) => { if (el.dataset.tour) pickTour(tourOf(el)); else act(e && e.type === 'keydown' ? 'enter' : 'click', +el.dataset.step); },
      select: el => { if (el.dataset.step != null) stepTo(+el.dataset.step, { reveal: false }); },
      close: () => (focusEditor(), true),
      menu: rowMenu,
    });
    root.addEventListener('keydown', e => {
      if (e.defaultPrevented || e.target.closest('#wtChat')) return;
      const how = wtutil.paneKey(e, { field: !!e.target.closest('input, textarea, select') }), t = tourShown();
      if (t && e.key === 'F8' && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); stepTo(t.step + (e.shiftKey ? -1 : 1)); return; }
      if (!how || !t) return;
      e.preventDefault();
      const row = e.target.closest('.pa-row[data-step]'), i = row ? +row.dataset.step : t.step;
      if (how === 'ask') askAbout(i); else stepTo(i);
    });
    listEl.addEventListener('toggle', e => { if (e.target.matches && e.target.matches('details[data-fold="others"]')) store.set('wt.others', e.target.open); }, true);
    // the pane's actions and Refresh are in its slot head's ⋯ (dock.js), above the layout's items
    if (CB.dock && CB.dock.headMenu) CB.dock.headMenu('walkthrough', (at, layout) => { showMenu(at, [...paneMenu(), 'sep', ...layout]); return true; });
    addEventListener('resize', schedule);
    if (typeof ResizeObserver !== 'undefined') new ResizeObserver(schedule).observe(root);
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
    CB.on('booted', () => { if (CB.inventory && CB.inventory.refresh) CB.inventory.refresh(); else drawPane(); });
    CB.on('inventory', () => {
      if (invAnswered || !CB.boot || !CB.boot.done) return;
      invAnswered = true;
      if (CB.pane) CB.pane.answered('walk-boot');
      drawPane();
    });
    CB.on('changes', () => {
      if (!shown()) return;
      clearTimeout(recheckTimer);
      recheckTimer = setTimeout(recheck, RECHECK_DELAY);
    });
    addEventListener('focus', () => { if (shown()) recheck(); });
    document.addEventListener('visibilitychange', watching);
    CB.help.push(['Enter / Shift+Enter', 'In the walkthrough question box: ask about the shown step / new line']);
    // the collapsed line (pa-scale): "Step 2 of 4"
    if (CB.pane && CB.pane.summary) CB.pane.summary('walkthrough', () => wtutil.summaryLine(tourShown()));
    CB.walk = {
      // the pane's pa-scale tier, read from its own size now: narrow | medium | short | wide
      tier: () => (scaler ? scaler.tier() : ''),
      // open shows the Walkthrough tab and the workspace's walkthrough if it has one (its first step, not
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
      // draw draws the pane again as app.js's walkthrough or its step changed; with list it reads the
      // saved walkthroughs again
      draw: (list = false) => { if (list || !tours) loadTours(); schedule(); },
      // note places the shown step's note in the editor at its line, or takes it away (app.js calls it
      // once a step's file is open and when the walkthrough closes); ed: the editor to use
      note: ed => syncNote(ed),
      // generateDialog opens Generate…, the dialog with what writes the walkthrough
      generateDialog: () => genDialog('view'),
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

  // a generation's record (internal/walkthrough/walkjob.go) opens here, where the tab follows it
  // a failed generation's Try again (its pill's, CB.jobs.retry) writes the same walkthrough again on its
  // tab, as the tab's own does: of what its record's go names (target), with the agent picked now
  const again = r => { const P = activeState(); if (P) generate(P, true, wtutil.walkTarget(r.go && r.go.args && r.go.args.target)); };
  if (window.CB && CB.jobs && CB.jobs.pane) CB.jobs.pane('walkthrough', 'walkthrough', { line: '#wtStatus .wt-run-head', retry: again });

  // wtutil.js loads just before this script; an index.html without it gets it loaded here
  if (typeof wtutil !== 'undefined') start();
  else {
    const sc = Object.assign(document.createElement('script'), { src: 'wtutil.js' });
    sc.onload = start;
    sc.onerror = () => console.error('walkthrough: cannot load wtutil.js');
    document.head.appendChild(sc);
  }
})();
