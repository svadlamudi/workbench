'use strict';
// inventory.js: CB.inventory, the one list of workspaces and asks the rail, Tree, tabs, header, ⌘J
// and Home read. Items come from overviewutil.cards (every workspace, not only the open ones), asks
// from sources (the built-in 'derived' one reads Today's action queue), and enrichers add to items.
// It recomputes, debounced, on the events that change them and tells cb:inventory.
(() => {
  const CB = window.CB;
  const U = shellutil;
  const HIDDEN = 'ws.hidden';
  const DEBOUNCE = 80;

  const sources = new Map();
  const enrichers = new Map();
  let items = [], byPath = new Map(), asks = [], askTotal = 0, timer = 0, built = false, computing = false;

  const safe = (fn, fallback) => { try { return fn(); } catch (err) { console.error(err); return fallback; } };
  const hiddenSet = () => new Set((store.get(HIDDEN, []) || []).filter(p => typeof p === 'string'));

  function ctx() {
    const ws = CB.ws;
    if (!ws) return null;
    const tabs = ws.list();
    const paths = new Set([...S.projects.map(p => p.path), ...tabs.map(t => t.path)]);
    const tasks = new Map(), marks = new Map(), counts = new Map();
    for (const p of paths) {
      if (ws.isTask(p)) tasks.set(p, ws.taskTitle(p));
      const a = ws.askSpace(p);
      if (a) marks.set(p, a);
      const n = ws.changed(p);
      if (n != null) counts.set(p, n);
    }
    const dash = ws.dashData();
    return { projects: S.projects, tabs, dash, tasks, asks: marks, marks, counts, groups: ws.groups.list(), now: Date.now() };
  }

  // derivedAsks turns Today's action queue (todayutil.actionQueue) into asks, so the badge and the
  // asks work before the server's ask model.
  function derivedAsks(c, cards) {
    if (typeof todayutil === 'undefined' || !c.dash) return [];
    const q = safe(() => todayutil.actionQueue(c.dash, CB.today && CB.today.inbox ? CB.today.inbox() : null, { statusSince: CB.today && CB.today.statusSince ? CB.today.statusSince() : {} }), null);
    if (!q) return [];
    const spaceOf = new Map((c.dash.tickets || []).filter(t => t && t.key && t.space && t.space.path).map(t => [t.key, t.space.path]));
    const sidOf = s => s.id || (s.tmux && s.tmux.session) || s.name || String(s.pid || '');
    const sessionCwd = new Map((c.dash.sessions || []).filter(Boolean).map(s => [sidOf(s), s.cwd || s.workspace || '']));
    const deepest = cwd => cards.reduce((best, x) => (x.path && (cwd === x.path || cwd.startsWith(x.path + '/')) && x.path.length > best.length ? x.path : best), '');
    const pathOf = (key, sid) => {
      const card = key && (cards.find(x => x.key === key && x.kind !== 'review') || cards.find(x => x.key === key));
      if (card) return card.path;
      if (spaceOf.get(key)) return spaceOf.get(key);
      const cwd = sessionCwd.get(sid) || '';
      return cwd ? deepest(cwd) : '';
    };
    const out = [];
    for (const g of q.groups || []) {
      for (const a of g.rows || []) {
        if (a.state !== 'now') continue;
        const p = a.primary || null;
        out.push({
          id: 'derived:' + a.id, workspace: pathOf(a.key, a.sid), key: a.key || '', kind: a.kind === 'devenv' ? 'devenv-turn' : a.kind,
          title: steputil.derivedTitle(a), detail: a.detail || '', message: a.message || '', askedBy: a.name || '',
          since: a.since || '', ref: '', context: '', options: [], questions: [], explainer: '', state: 'open', session: a.sid || a.name || '',
          delivery: 'message', holdsOthers: a.holdsDevEnv || 0,
          act: p ? { id: ACT_IDS[p.act] || String(p.act || ''), label: p.act === 'details' ? 'Open on Board' : p.label || 'Open', run: () => runPrimary(p, a) } : null,
        });
      }
    }
    return out;
  }

  // ACT_IDS name the derived primaries Home carries out itself, so they show each once.
  const ACT_IDS = { details: 'board', review: 'open' };

  function runPrimary(p, a) {
    if (typeof p.act === 'function') return p.act();
    if (p.href) return window.open(p.href, '_blank', 'noopener');
    if (!a.key || !CB.dash || !CB.dash.details) return;
    if (CB.shell && CB.shell.tabs) CB.shell.tabs.show('board', 'ask');
    CB.dash.details(a.key);
  }

  sources.set('derived', c => ({ asks: derivedAsks(c, c.cards) }));

  // dedupe lets a server ask replace the derived waiting or turn ask of the same session, whatever
  // workspace each names: the server's ask takes the derived one's workspace and key when it has none,
  // so one question is one ask, in its workspace.
  function dedupe(list) {
    const isDerived = a => String(a.id).startsWith('derived:');
    const sessionAsk = a => isDerived(a) && (a.kind === 'waiting' || a.kind === 'turn') && !!a.session;
    const derived = new Map(list.filter(sessionAsk).map(a => [a.session, a]));
    const real = new Set();
    for (const a of list) {
      if (isDerived(a) || !a.session) continue;
      const d = derived.get(a.session) || derived.get(a.tmux);
      if (!d) continue;
      real.add(d.session);
      if (!a.workspace || !knownPath(a.workspace)) a.workspace = d.workspace || a.workspace;
      if (!a.key) a.key = d.key;
    }
    return list.filter(a => !(sessionAsk(a) && real.has(a.session)));
  }
  let knownPath = () => true;

  // signatureOf is a build's answer as text, functions left out; '' when it can't be said (it then
  // always counts as changed)
  let lastSig = '', told = false;
  const signatureOf = (all, asks) => { try { return JSON.stringify([all, asks]); } catch { return ''; } };

  // compute builds the items; a primary or enricher reading the inventory meanwhile gets the last build.
  function compute() {
    if (computing) return;
    computing = true;
    try { build(); } finally { computing = false; }
  }

  function build() {
    timer = 0;
    if (settle) settle.clean();
    const c = ctx();
    if (!c) return;
    const cards = overviewutil.cards(c);
    c.cards = cards;
    const extraItems = [], allAsks = [];
    for (const [id, fn] of sources) {
      const got = safe(() => fn(c), null) || {};
      if (Array.isArray(got.items)) extraItems.push(...got.items.filter(it => it && it.path));
      if (Array.isArray(got.asks)) allAsks.push(...got.asks.filter(Boolean).map(a => ({ state: 'open', workspace: '', ...a, source: a.source || id })));
    }
    const tickets = new Map(((c.dash && c.dash.tickets) || []).filter(t => t && t.key).map(t => [t.key, t]));
    knownPath = (paths => p => paths.has(p))(new Set(cards.map(x => x.path)));
    const inv = U.inventoryOf(cards, dedupe(allAsks), c.groups, hiddenSet(), { now: c.now, tickets, marks: c.marks });
    const known = new Set(inv.items.map(i => i.path));
    const hidden = hiddenSet();
    const added = extraItems.filter(i => !known.has(i.path)).map(i => {
      const mine = inv.asks.filter(a => a.workspace === i.path);
      return { kind: 'nt', open: false, parked: false, archived: false, sessions: [], terminals: 0, group: null, title: '', key: '', name: i.path, state: 'idle', stage: null, initials: '', status: '', since: '', ...i, hidden: hidden.has(i.path), asks: mine, askCount: mine.length };
    });
    const labels = U.initials([...inv.items, ...added]);
    for (const it of added) if (!it.initials) it.initials = labels.get(it.path) || '';
    const all = [...inv.items, ...added], stepAsks = [], drop = new Set();
    for (const it of all) {
      keepStage(it);
      for (const fn of enrichers.values()) safe(() => fn(it, c));
      it.agentWorking = it.kind === 'review' && it.review && typeof it.review.working === 'boolean' ? it.review.working
        : it.state === 'work' || (it.sessions || []).some(s => s && (s.state === 'working' || s.state === 'starting'));
      safe(() => applyStep(it, stepAsks, drop));
    }
    items = all;
    byPath = new Map(all.map(i => [i.path, i]));
    const open = U.sortAsks([...inv.asks.filter(a => !drop.has(a.id)), ...stepAsks]);
    const once = new Set(steputil.dedupeAsks(open, all));
    asks = open.filter(a => (a.state != null && a.state !== 'open') || once.has(a));
    const repeated = new Set(open.filter(a => !asks.includes(a)).map(a => a.id));
    for (const it of all) {
      const mine = (it.asks || []).filter(a => !repeated.has(a.id)), gone = (it.asks || []).length - mine.length;
      if (gone) { it.asks = mine; it.askCount = Math.max(0, (+it.askCount || 0) - gone); }
    }
    for (const a of asks) if (a.workspace && !byPath.has(a.workspace)) a.workspace = ''; // no workspace on disk: not in a workspace (D8)
    askTotal = asks.length;
    built = true;
    // cb:inventory says the items or asks changed: a build that answers as the last did tells no
    // view to draw again (perf r33), unless it was asked for (refresh: what the views show besides
    // the items changed)
    const sig = signatureOf(all, asks), asked = told;
    told = false;
    if (sig && sig === lastSig && !asked) return;
    lastSig = sig;
    CB.emit('inventory', { n: items.length, asks: askTotal });
  }

  // keepStage holds the stepper where the work stands (steputil.stageCur): Ship while PRs are open,
  // Review while the agent answers a round.
  function keepStage(it) {
    if (!it.ticket || !it.stage || it.kind === 'review' || it.kind === 'review-request') return;
    const cur = steputil.stageCur(it.ticket, it.stage.cur);
    if (cur !== it.stage.cur) it.stage = U.stageOf(it.ticket, { cur });
  }

  // sending holds, by workspace, the round that just went to its agent (a review's delivered rounds
  // grew), until the agent is seen working or the dashboard has read it a few times.
  const sending = new Map(), delivered = new Map();
  const SENDING_READS = 4;
  function roundsDelivered(d) {
    const ws = d && d.workspace, st = ws && CB.reviews ? CB.reviews.state(ws) : null;
    if (!st) return;
    const sent = (st.rounds || []).filter(r => r && r.delivered), n = sent.length;
    if (delivered.has(ws) && n > delivered.get(ws)) { sending.set(ws, { round: Math.max(...sent.map(r => +r.n || 0)), reads: 0 }); schedule(); }
    delivered.set(ws, n);
  }
  // roundSending follows a Send from its click (review.js's RV.sending): the step is the agent's at
  // once ("Sending round N"), and when the request is done the review read after it says what is
  // true: a round delivered (roundsDelivered took over), or one queued or refused (the mark goes).
  function roundSending(d) {
    const ws = d && d.workspace;
    if (!ws) return;
    if (d.round) sending.set(ws, { round: +d.round, reads: 0, optimistic: true });
    else if (sending.has(ws) && sending.get(ws).optimistic) sending.delete(ws);
    clearTimeout(timer);
    compute();
  }
  // an optimistic mark (the click's) outlives board reads: Undo or the request's end clears it
  function dashboardRead() {
    for (const [ws, s] of sending) if (!s.optimistic && ++s.reads > SENDING_READS) sending.delete(ws);
  }

  // applyStep gives the item its step (steputil.stepOf), the one "what's next" every surface reads,
  // with the state, Next and stepper note that follow from it; a step that is yours and has no ask
  // becomes one, and a paused workspace's session asks are dropped, so every count agrees.
  function applyStep(it, stepAsks, drop) {
    const P = CB.shell && CB.shell.primary;
    const candidates = P && P.candidatesFor ? P.candidatesFor(it) : P && P.currentFor ? [P.currentFor(it)].filter(Boolean) : [];
    if (sending.has(it.path) && it.agentWorking) sending.delete(it.path);
    let step = steputil.stepOf(it, { candidates, sending: sending.get(it.path) || null });
    const yielded = new Set(steputil.yielded(step).map(a => a.id));
    for (const id of yielded) drop.add(id);
    for (const a of it.asks || []) if (steputil.endedTurn(it, a)) yielded.add(a.id), drop.add(a.id);
    const real = (it.asks || []).filter(a => !steputil.isStepAsk(a) && !yielded.has(a.id));
    if (yielded.size) it.asks = real;
    // the workspace is all its sessions (D40, sessutil.js): one waiting at its prompt makes a step
    // that is not yours yours, one at work raises a step that rests
    const acts = CB.crew && CB.crew.sessionActivities ? CB.crew.sessionActivities(it.path) : null;
    const held = step.word === 'Paused' || step.tone === 'fail';
    const lifted = sessutil.lift(step, sessutil.summary({ ...it, step, asks: held ? real.filter(a => a.kind !== 'waiting' && a.kind !== 'turn') : real }, { activities: acts }));
    if (lifted !== step) { step = lifted; if (step.tone === 'work') it.agentWorking = true; }
    if (step.word === 'Paused' || step.tone === 'fail') {
      for (const a of real) if (a.kind === 'waiting' || a.kind === 'turn') drop.add(a.id);
      it.asks = real.filter(a => !drop.has(a.id));
    } else if (step.actor === 'you' && !real.length) {
      const ask = { ...steputil.stepAsk(it, step), act: { id: 'open', label: 'Open workspace', run: () => CB.inventory.activate(it.path) } };
      stepAsks.push(ask);
      it.asks = [ask];
    }
    it.askCount = it.asks.length;
    step.count = step.actor === 'you' ? it.askCount : 0;
    it.step = step;
    it.sess = sessutil.summary(it, { activities: acts });
    it.state = steputil.stateOfStep(step, it);
    it.next = steputil.nextOfStep(step);
    const review = it.stage && Array.isArray(it.stage.steps) && it.ticket ? it.stage.steps.find(s => s.id === 'review' && s.cur) : null;
    if (review) review.note = steputil.reviewNote(it);
  }

  // a change asks for a build: at the head of the next frame's drawing (CB.draws, perf r33), so the
  // views drawn in it read one build, else after DEBOUNCE; a read before then builds at once
  const settle = CB.draws ? CB.draws.surface('inventory', () => { if (!computing) compute(); }, { first: true }) : null;
  const schedule = () => { if (settle) settle.mark(); else if (!timer) timer = setTimeout(compute, DEBOUNCE); };
  const ensure = () => {
    if (computing) return;
    if (settle) { if (!built) compute(); else settle.now(); return; }
    if (!built || timer) { clearTimeout(timer); compute(); }
  };

  CB.inventory = {
    all: () => { ensure(); return items.slice(); },
    get: path => { ensure(); return byPath.get(path) || null; },
    asks: () => { ensure(); return asks.slice(); },
    askCount: () => { ensure(); return askTotal; },
    // needing is the one count of what needs you (steputil.needing): the anvil's badge and Home's count.
    needing: () => { ensure(); return steputil.needing(CB.asks ? CB.asks.list() : asks, items); },
    workspacesWithAsks: () => { ensure(); return [...new Set(asks.map(a => a.workspace).filter(Boolean))]; },
    // bucket and buckets are the one answer to which workspaces need you, are stopped, working,
    // waiting, idle or parked (steputil.bucketOf): every count and every list by state reads them.
    bucket: item => steputil.bucketOf(item),
    buckets: () => { ensure(); return steputil.buckets(items, asks); },
    addSource(id, fn) { sources.set(id, fn); schedule(); },
    addEnricher(id, fn) { enrichers.set(id, fn); schedule(); },
    activate(path) {
      const it = CB.inventory.get(path);
      if (it && typeof it.activate === 'function') return it.activate();
      if (CB.ws) CB.ws.open(path);
    },
    hide(path, on = true) {
      if (!on && !hiddenSet().has(path)) return;
      const h = hiddenSet();
      if (on) h.add(path); else h.delete(path);
      store.set(HIDDEN, [...h]);
      clearTimeout(timer);
      compute();
    },
    // refresh builds again at once and tells the views, if nothing changed in the items too
    refresh: () => { clearTimeout(timer); told = true; compute(); },
    // stepFor is item's step as its primaries stand now (candidates), for the header's primary
    // between two computes.
    stepFor: (item, candidates) => safe(() => steputil.stepOf(item, { candidates, sending: sending.get(item.path) || null }), item.step),
  };

  // the views drawn in a frame read one build: it settles first (CB.draws, perf r33)
  if (CB.draws) CB.draws.before(ensure);
  CB.on('reviews', roundsDelivered);
  CB.on('round-sending', roundSending);
  CB.on('dashboard', dashboardRead);
  for (const ev of ['dashboard', 'askspaces', 'workspace', 'ws-groups', 'project', 'inbox', 'workspace-closed', 'primary']) CB.on(ev, schedule);
  // a workspace closed from the rail and opened again, by any way (⌘K, ⌘J, + › Open workspace, a
  // link), is listed in the rail again: the one shown always has its avatar (Z4-03)
  CB.on('workspace', ws => { if (ws && ws.path) CB.inventory.hide(ws.path, false); });
  addEventListener('storage', e => { if (e.key === 'cb.' + HIDDEN) schedule(); });
})();
