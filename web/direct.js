'use strict';
// direct.js: the straight way to where the user is needed (rule 0.6). CB.direct.toAsk(ask) opens the
// ask's workspace on the spot it is answered at (steputil.askSpot): the composer with the keyboard
// for a question, the plan for a decision, the hand-off beside the change for a review, the PRs of a
// review space. toWorkspace(path) opens a workspace exactly as it was left (its avatar, a card's
// Open, a Home row): nothing jumps to an action. toNeed(path) is an action control's way in (a chip,
// ⌘J's ⏎): the workspace at its first open ask of yours, else as it was left. reviewHandoff(path) is
// the one action of a ready hand-off, whatever shows it: the header, the hand-off's head, the Board's
// drawer, card and menu, Home, the hover card and ⌘J.
(() => {
  const SETTLE_MS = 4000;
  const frame = () => new Promise(r => requestAnimationFrame(r));
  const activePath = () => { const ws = CB.ws && CB.ws.active && CB.ws.active(); return ws ? (ws.stack ? ws.stack.parent : ws.path) : ''; };
  const headerShows = path => { const h = document.querySelector('#wshead'); return !!h && !h.classList.contains('hidden') && activePath() === path; };

  // shown opens the workspace at path and resolves once its header shows, false if it never does
  async function shown(path) {
    if (!path || !CB.inventory) return false;
    await Promise.resolve(CB.inventory.activate(path)).catch(() => {});
    const t0 = performance.now();
    while (!headerShows(path)) { if (performance.now() - t0 > SETTLE_MS) return false; await frame(); }
    return true;
  }

  // besideChange shows the Ticket pane, where the hand-off is, without covering the change
  function besideChange() {
    CB.panes.show('ticket', 'handoff');
    for (const slot of ['left', 'right', 'bottom']) if (CB.panes.maximized(slot)) CB.panes.maximize(slot, false);
    const top = document.querySelector('#rpTicket');
    if (top) top.scrollTop = 0;
  }

  async function reviewHandoff(path) {
    if (!path) return false;
    // once the agent answered a round, the review is of what that round changed: straight to it
    if (CB.rounds && CB.rounds.reviewAnswer && await shown(path) && await CB.rounds.reviewAnswer(path)) return true;
    const started = CB.reviewMode ? await CB.reviewMode.start(path) : await shown(path);
    if (activePath() !== path) return false;
    besideChange();
    return started;
  }

  const SPOTS = {
    compose: (it, ask) => CB.crew && CB.crew.message(it.path, ask.source === 'step' ? null : ask),
    plan: () => { CB.panes.show('plan', 'ask'); },
    handoff: it => reviewHandoff(it.path),
    prs: () => CB.panes.show('prs', 'ask'),
    comments: () => CB.panes.show('comments', 'ask'),
    env: () => CB.panes.show('env', 'ask'),
    rounds: () => CB.panes.show('rounds', 'ask'),
    act: (it, ask) => ask.act.run(),
    workspace: () => {},
  };

  async function toAsk(ask) {
    const a = ask || {};
    if (!a.workspace) { if (a.act && typeof a.act.run === 'function') a.act.run(); return false; }
    const it = CB.inventory.get(a.workspace);
    if (it && it.kind === 'review-request') { CB.inventory.activate(a.workspace); return true; }
    if (!await shown(a.workspace)) return false;
    const item = CB.inventory.get(a.workspace) || { path: a.workspace };
    await SPOTS[steputil.askSpot(a, item)](item, a);
    return true;
  }

  // toNeed is an action control's way into a workspace: it lands on its first open ask, but a hand-off
  // only shows beside the change, and only until its review begins (drafts or a round make the step's
  // primary another one), so a review under way keeps its place and panes.
  const reviewNotBegun = it => !!it.step && [steputil.ANSWER_ASK, 'approve'].includes(it.step.primary);
  const isOpen = a => !!a && (a.state == null || a.state === 'open');
  const isReal = a => a.source !== 'step' && a.kind !== 'primary';
  async function toNeed(path) {
    const it = CB.inventory && CB.inventory.get(path);
    const asks = it && it.kind !== 'review-request' ? (it.asks || []).filter(isOpen) : [];
    const ask = asks.find(isReal) || (it && it.step && it.step.actor === 'you' ? asks[0] : null);
    if (!ask) { if (CB.inventory) CB.inventory.activate(path); return !!it; }
    if (steputil.askSpot(ask, it) !== 'handoff') return toAsk({ ...ask, workspace: path });
    if (!await shown(path)) return false;
    if (reviewNotBegun(it)) besideChange();
    return true;
  }

  // toWorkspace is a plain switch (its avatar, a card's Open, a Home row): the workspace exactly as it
  // was left, its panes, tabs and scroll (a first visit, apputil's defaults), whatever it asks
  async function toWorkspace(path) {
    const it = CB.inventory && CB.inventory.get(path);
    if (CB.inventory) await Promise.resolve(CB.inventory.activate(path)).catch(() => {});
    return !!it;
  }

  CB.direct = { toAsk, toWorkspace, toNeed, reviewHandoff };
})();
