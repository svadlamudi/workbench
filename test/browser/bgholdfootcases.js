'use strict';
// bgholdfootcases.js: the browser test of the Changes foot's helper button in ACME-12's own workspace
// under review (bg-hold-approve), on bgholdfoot.html (changes.html's stand-in server), whole and in a
// window 412 and 380 wide. The foot is there in every status till the work ships (W115): before the
// hand-off Approve is off saying so, with Ask for hand-off while the agent is idle; while the agent
// works or its ended turn leaves helpers running (teammates, background agents, workflows: the
// dashboard session's helpers) Approve is off, and beside it a small neutral spinner button lists them
// ("Agent (this session)" first, with its run time) in a dialog by it, which Esc or a click outside
// closes. Nothing running, or a background shell alone, shows no button and keeps no room for one.
// An approval held for helpers (the server's hold) says so in the foot and the chip, with Send now;
// once they end it goes, and the button fades out, Approve coming on with no reload. At each width the
// foot keeps every button whole (narrow.js) and its box when busy (busyguard.js); the busy guard's own
// rules are checked once. It writes {cases: [{label, ok, got, want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 10000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(30); } return true; }
  const q = s => document.querySelector(s);
  const qa = s => [...document.querySelectorAll(s)];
  const words = el => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
  const iso = t => new Date(t).toISOString(), now = Date.now();
  const W = window.NARROW ? ` in a ${window.NARROW}px window` : '';

  // the ticket's status and review and its agent session as the dashboard gives them
  const DASH = { status: 'awaiting-review', repos: [] };
  let SESSION = null;
  // DELIVERS are the rounds Send now sent (POST /api/reviews/deliver), each typed at once
  const DELIVERS = [];
  // MESSAGES are the lines typed into the ticket's session (POST /api/tickets/message): Ask for hand-off's
  const MESSAGES = [];
  // SUBMITS are the rounds the Send round dialog sent (POST /api/reviews/submit)
  const SUBMITS = [];
  const inner = window.fetch;
  window.fetch = async (url, opts = {}) => {
    const u = new URL(String(url), 'http://workbench.test'), method = String(opts.method || 'GET').toUpperCase();
    if (method === 'POST' && u.pathname === '/api/tickets/message') {
      MESSAGES.push(JSON.parse(opts.body || '{}'));
      return new Response(JSON.stringify({ ok: true, delivered: 'typed' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (method === 'POST' && u.pathname === '/api/reviews/submit') {
      SUBMITS.push(JSON.parse(opts.body || '{}'));
      return new Response(JSON.stringify({ ok: true, round: 2, delivered: 'typed', session: 'ACME-12-claude', prompt: 'Approved' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (method === 'POST' && u.pathname === '/api/reviews/deliver') {
      const n = +JSON.parse(opts.body || '{}').round || 0;
      DELIVERS.push(n);
      for (const r of REVIEW.rounds) if (r.n === n) Object.assign(r, { queuedAt: '', delivered: 'typed', deliveredAt: iso(Date.now()) });
      DASH.review = { ...DASH.review, queued: [] };
      return new Response(JSON.stringify({ ok: true, round: n, delivered: 'typed', session: 'ACME-12-claude' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (method === 'GET' && u.pathname === '/api/dashboard') {
      const r = await inner(url, opts), data = await r.json();
      for (const t of data.tickets) Object.assign(t, DASH);
      if (SESSION) data.sessions = [...(data.sessions || []), { id: 'sid-12', agent: 'claude', ticket: 'ACME-12', lastActive: iso(Date.now()), ...SESSION, tmux: { session: 'ACME-12', kind: 'claude', role: 'ticket', ticket: 'ACME-12', claudeSession: 'sid-12' } }];
      return new Response(JSON.stringify(data), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return inner(url, opts);
  };

  const DONE = { did: 'Retried on 503', evidence: [] };
  const line = (id, extra) => ({ id, file: 'api/store.go', side: 'new', start: 12, end: 14, anchor: 'x', body: `comment ${id}`, status: 'resolved', resolution: DONE, round: 1, created: iso(now - 3600e3), updated: iso(now - 3600e3), ...extra });
  const round = (n, extra) => ({ n, verdict: 'changes', submitted: iso(now - 7200e3), summary: '', comments: [], feedback: '', delivered: 'typed', deliveredAt: iso(now - 7200e3), ...extra });
  // TEAM are the teammates a turn left running, as the server lists a session's helpers
  const TEAM = [{ name: 'fable-handoff', kind: 'teammate', started: iso(now - 12 * 60e3) }, { name: 'fable-ops-skills', kind: 'teammate' }];
  const answered = [round(1, { comments: ['c1'] })];
  // STUCK: a teammate that has written nothing for 25 minutes beside one that writes
  const STUCK = [{ name: 'fable-handoff', kind: 'teammate', started: iso(now - 40 * 60e3), wrote: iso(now - 25 * 60e3) }, { name: 'fable-ops-skills', kind: 'teammate', started: iso(now - 30 * 60e3), wrote: iso(now - 60e3) }];
  // STATES: nothing running; a turn ended with a background shell alone; with 2 teammates at work; and
  // the approval (round 2) held for them
  const STATES = {
    none: { rounds: answered, session: { state: 'idle' } },
    shell: { rounds: answered, session: { state: 'idle', detail: 'background shell' } },
    helpers: { rounds: answered, session: { state: 'idle', detail: 'background: 2 teammates', helpers: TEAM } },
    // W115: a ticket still at research, no round, its agent at work (7 minutes into its turn) or idle;
    // one at review whose agent works on
    research: { status: 'research', rounds: [], session: { state: 'working', detail: 'responding', transcript: { promptAt: iso(now - 7 * 60e3) } } },
    researchIdle: { status: 'research', rounds: [], session: { state: 'idle' } },
    reviewWork: { rounds: answered, session: { state: 'working', detail: 'responding', transcript: { promptAt: iso(now - 3 * 60e3) } } },
    three: { rounds: answered, session: { state: 'idle', detail: 'background: 2 teammates, 1 agent', helpers: [...TEAM, { name: 'Explore the auth paths', kind: 'agent' }] } },
    held: { rounds: [...answered, round(2, { verdict: 'approved', delivered: '', deliveredAt: '', queuedAt: iso(now - 60e3) })], session: { state: 'idle', detail: 'background: 2 teammates', helpers: TEAM }, review: { verdict: 'approved' } },
    // bghold-escape: one teammate quiet 25 minutes (stuck, say); the same with PRs open; an approval
    // made anyway, held for the agent's turn at work
    stuck: { rounds: answered, session: { state: 'idle', detail: 'background: 2 teammates', helpers: STUCK } },
    stuckPRs: { rounds: answered, session: { state: 'idle', detail: 'background: 2 teammates', helpers: STUCK }, repos: [{ name: 'api', pr: { url: 'https://github.com/acme/api/pull/7', number: 7 } }] },
    heldAnyway: { rounds: [...answered, round(2, { verdict: 'approved', delivered: '', deliveredAt: '', queuedAt: iso(now - 60e3), pastHelpers: true })], session: { state: 'working', detail: 'responding', transcript: { promptAt: iso(now - 2 * 60e3) }, helpers: STUCK }, review: { verdict: 'approved' } },
  };
  async function to(name) {
    const st = STATES[name];
    Object.assign(REVIEW, { rounds: JSON.parse(JSON.stringify(st.rounds)), comments: [line('c1')], round: st.rounds.length + 1 });
    DASH.status = st.status || 'awaiting-review';
    DASH.repos = st.repos || [];
    DASH.review = { round: st.rounds.length + 1, submitted: iso(now - 7200e3), queued: st.rounds.filter(r => r.queuedAt).map(r => r.n), ...(st.review || {}) };
    SESSION = st.session;
    await CB.dash.refresh();
    await CB.reviews.load(ROUNDS.SPACE, { maxAge: 0 });
    for (let i = 0; i < 3; i++) await CB.dash.refresh();
    await sleep(60);
  }
  const footEl = () => q('#cvPane .cvp-foot');
  const foot = () => { const b = q('#cvPane .cvp-foot .cm-submit-btn'); return b ? [words(b), b.disabled, words(q('#cvPane .cvp-foot .cm-submit-why'))] : null; };
  const hb = () => q('#cvPane .cvp-foot .cm-helpers:not(.mo-ghost)');
  // spins: the button shows the ld-spin spinner turning; under the reduced motion the runner asks for
  // it stands still (app.css), so there the sheet's turning rule for it stands in
  const turnRule = () => [...document.styleSheets].flatMap(ss => { try { return [...ss.cssRules]; } catch { return []; } }).some(r => r.selectorText === '.ld-spin' && /animation: ld-turn/.test(r.cssText));
  const spins = b => { const s = b && b.querySelector('.ld-spin'); return !!s && (getComputedStyle(s).animationName === 'ld-turn' || (matchMedia('(prefers-reduced-motion: reduce)').matches && turnRule())); };
  const inWindow = el => { const r = el.getBoundingClientRect(); return r.left >= -0.5 && r.top >= -0.5 && r.right <= innerWidth + 0.5 && r.bottom <= innerHeight + 0.5; };
  const APPROVE = 'Approve & open draft PRs…';
  // watchGhosts notes whether the helper button leaves fading (a motion.js ghost of it); its answer
  // stops the watch
  const watchGhosts = () => {
    let seen = false;
    const mo = new MutationObserver(() => { if (q('#cvPane .cvp-foot .cm-helpers.mo-ghost')) seen = true; });
    mo.observe(q('#cvPane'), { subtree: true, attributes: true, attributeFilter: ['class'], childList: true });
    return () => { mo.disconnect(); return seen; };
  };
  // grey: a colour with no hue (red, green and blue within a few steps of each other)
  const grey = c => { const [r, g, b] = (String(c).match(/[\d.]+/g) || []).map(Number); return Math.max(r, g, b) - Math.min(r, g, b) <= 8; };

  addEventListener('DOMContentLoaded', async () => {
    try {
      const { SPACE } = ROUNDS;
      await until(() => READY && S.pid === 'acme-12' && !!CB.reviews.state(SPACE), 20000);
      // w134f: in a narrow window the sidebar is a drawer over the editor, opened here at the slot's
      // minimum (160px, as a user drags it): the narrow pane the foot is fitted to
      if (window.NARROW) CB.rp.slots.setSizes({ ...CB.rp.slots.sizes(), left: 160 });
      CB.views.show('changes');
      if (window.NARROW) await until(() => q('#app').classList.contains('drawer-open') && Math.round(q('#sidebar').getBoundingClientRect().width) === 160, 3000, 'the Changes drawer open at 160px');

      await to('none');
      await until(() => !!foot() && foot()[0] === APPROVE, 3000);
      check(`nothing running${W}: no helper button and no room kept for one, Approve on`, [!!q('#cvPane .cvp-foot .cm-helpers'), foot()], [false, [APPROVE, false, '']]);

      await to('shell');
      await sleep(60);
      check(`a background shell alone${W}: no helper button, and Approve stays on`, [!!q('#cvPane .cvp-foot .cm-helpers'), foot()], [false, [APPROVE, false, '']]);

      // W115: the foot is there before any hand-off, Approve off with why; the spinner lists the agent's
      // own session at work, by name and run time
      const NH = "The agent hasn't handed this off for review yet";
      await to('research');
      // (each check stands alone: where the foot or the spinner is missing it says so and goes on)
      const lab = el => (el ? el.getAttribute('aria-label') : null);
      await until(() => !!foot() && !!hb(), 3000, false);
      check(`a ticket at research, no round, its agent at work${W}: the foot is there, Approve off with why, the spinner named for the agent, no Ask for hand-off`,
        [foot(), lab(hb()), !!q('#cvPane .cvp-foot .cm-ask')], [[APPROVE, true, NH], 'The agent is still working', false]);
      if (window.NARROWGUARD) check(`the foot at research${W}: no button cut off`, NARROWGUARD.cut(footEl()), []);
      if (hb()) hb().click();
      await until(() => !!q('.cv-help-pop'), 3000, false);
      check(`its list${W} names the agent's own session and how long its turn has run`,
        [lab(q('.cv-help-pop')), qa('.cv-help-pop .cv-help-row').map(r => [...r.children].map(words))], ['The agent is still working', [['Agent (this session)', 'session', '7 min']]]);
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await until(() => !q('.cv-help-pop'), 3000, false);

      // idle at research: Ask for hand-off types one line into its session after a hold whose Undo sends nothing
      await to('researchIdle');
      await until(() => !!foot() && !!q('#cvPane .cvp-foot .cm-ask') && !hb(), 3000, false);
      const askEl = q('#cvPane .cvp-foot .cm-ask');
      check(`a ticket at research, its agent idle${W}: Approve off with why, Ask for hand-off by it, no spinner`, [foot(), words(askEl), !!hb()], [[APPROVE, true, NH], 'Ask for hand-off', false]);
      if (window.NARROWGUARD) check(`the foot with Ask for hand-off${W}: nothing cut off`, NARROWGUARD.cut(footEl()), []);
      if (askEl) {
      // the ask is a hold (CB.notify): its pill's Undo sends nothing; once it goes out, the line is typed
      const asked = () => FAKE.records.find(r => r.kind === 'hold' && r.state === 'held' && /^Asking ACME-12's agent to hand off for review/.test(r.text));
      const pillOf = re => qa('#toast > .nb:not(.mo-ghost)').find(x => re.test(words(x)));
      askEl.click();
      await until(() => !!asked() && !!pillOf(/hand off/), 3000);
      const undoBtn = pillOf(/hand off/) && pillOf(/hand off/).querySelector('.nb-undo');
      if (undoBtn) undoBtn.click();
      await until(() => !asked(), 3000, false);
      await sleep(200);
      check(`Ask for hand-off${W} holds the line for an Undo, which sends nothing`, [!!undoBtn, MESSAGES.length], [true, 0]);
      q('#cvPane .cvp-foot .cm-ask').click();
      await until(() => !!asked(), 3000);
      if (asked()) FAKE.goOutNow(asked().id);
      await until(() => MESSAGES.length === 1, 5000);
      check(`once the hold ends${W} it types one line into the ticket's session asking it to hand off`, MESSAGES, [{ key: 'ACME-12', text: reviewutil.handoffAsk('ACME-12') }]);
      }

      // at review, the agent at work on a round: Approve off, the spinner lists it; it ends: the button
      // fades and Approve comes on, with no reload
      await to('reviewWork');
      await until(() => !!foot() && !!hb(), 3000, false);
      check(`at review, the agent at work${W}: Approve off with why, the spinner named for it`, [(foot() || [])[0], (foot() || [])[1], lab(hb())], [APPROVE, true, 'The agent is still working']);
      CB.motion.reduced(false);
      const gone = watchGhosts();
      await to('none');
      await until(() => !q('#cvPane .cvp-foot .cm-helpers') && !!foot() && !foot()[1], 3000, false);
      check(`the agent's turn ends${W}: the spinner fades out and Approve comes on, no reload`, [gone(), !!q('#cvPane .cvp-foot .cm-helpers'), foot()], [true, false, [APPROVE, false, '']]);
      CB.motion.reduced(null);

      await to('helpers');
      await until(() => !!hb(), 3000);
      const b = hb(), sub = q('#cvPane .cvp-foot .cm-submit-btn'), br = b.getBoundingClientRect(), sr = sub.getBoundingClientRect();
      check(`2 teammates at work${W}: the helper button sits right beside Approve, spinning in its own neutral ink, named for them; Approve is off, saying it waits for them (W115)`,
        [spins(b), b.getAttribute('aria-label'), b.title, br.left - sr.right >= 0 && br.left - sr.right <= 12, Math.abs((br.top + br.bottom) / 2 - (sr.top + sr.bottom) / 2) < 2,
          getComputedStyle(b.querySelector('.ld-spin')).borderTopColor === getComputedStyle(b).color, grey(getComputedStyle(b).color), foot(), b.getAttribute('aria-haspopup')],
        [true, '2 helpers still working', '2 helpers still working', true, true, true, true, [APPROVE, true, 'Its 2 helpers are still working (fable-handoff, fable-ops-skills) · you can approve once they finish'], 'dialog']);
      if (window.NARROWGUARD) check(`the foot with the helper button${W}: no button cut off, no toast squeezed`, [NARROWGUARD.cut(footEl()), NARROWGUARD.toasts()], [[], []]);
      const g = await BUSYGUARD.check(footEl());
      check(`the foot with the helper button${W}: each button keeps its box busy, its spinner and words inside it`, [g.buttons.includes('2 helpers still working'), g.out, BUSYGUARD.rest(footEl())], [true, [], []]);

      hb().click();
      await until(() => !!q('.cv-help-pop'), 3000);
      const pop = q('.cv-help-pop'), rows = qa('.cv-help-pop .cv-help-row').map(r => [...r.children].map(words));
      check(`a click${W} lists both helpers, name, kind and how long it ran, in a dialog named for them, by the button and inside the window`,
        [pop.getAttribute('role'), pop.getAttribute('aria-label'), rows, hb().getAttribute('aria-expanded'), pop.getBoundingClientRect().bottom <= hb().getBoundingClientRect().top + 1, inWindow(pop)],
        ['dialog', '2 helpers still working', [['fable-handoff', 'teammate', '12 min'], ['fable-ops-skills', 'teammate']], 'true', true, true]);
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await until(() => !q('.cv-help-pop'), 3000);
      check(`Esc${W} closes the list, the keyboard back on its button`, [!!q('.cv-help-pop'), document.activeElement === hb(), hb().getAttribute('aria-expanded')], [false, true, 'false']);
      hb().click();
      await until(() => !!q('.cv-help-pop'), 3000);
      q('#cvPane').dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      await until(() => !q('.cv-help-pop'), 3000);
      check(`a click outside${W} closes the list`, !!q('.cv-help-pop'), false);

      // the list stays with the button the foot shows: one drawn anew while it is open reads expanded,
      // the list by it, and a click on it closes the list; a resize that moves the button moves the list
      hb().click();
      await until(() => !!q('.cv-help-pop'), 3000);
      const anew = hb().cloneNode(true);
      anew.setAttribute('aria-expanded', 'false');
      hb().replaceWith(anew);
      await to('three');
      await until(() => qa('.cv-help-pop .cv-help-row').length === 3, 3000);
      const by = () => { const p = q('.cv-help-pop').getBoundingClientRect(), b = hb().getBoundingClientRect(); return Math.abs(p.bottom - (b.top - 6)) < 1.5 || Math.abs(p.top - (b.bottom + 6)) < 1.5; };
      check(`a helper button drawn anew while its list is open${W}: it reads expanded, the list by it, listing the third helper`,
        [hb() === anew, hb().getAttribute('aria-expanded'), by(), words(q('.cv-help-pop .cv-help-title'))], [true, 'true', true, '3 helpers still working']);
      footEl().style.transform = 'translateY(-40px)';
      dispatchEvent(new Event('resize'));
      await sleep(30);
      check(`a resize that moves the helper button${W} moves its list with it`, by(), true);
      footEl().style.transform = '';
      dispatchEvent(new Event('resize'));
      hb().dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      hb().click();
      await sleep(120);
      check(`a click on the helper button drawn anew${W} closes its list`, [!!q('.cv-help-pop'), hb().getAttribute('aria-expanded')], [false, 'false']);

      // approved while they work: held, the foot and the chip saying what it waits for; then they end
      await to('held');
      const heldWhy = 'Approved · goes to the agent once its 2 helpers finish (fable-handoff, fable-ops-skills)';
      await until(() => !!foot() && foot()[2] === heldWhy, 3000);
      check(`an approval held for the helpers${W}: the foot says what it waits for, the button still beside it, the chip too`,
        [foot(), !!hb(), steputil.reviewNote(CB.inventory.get(SPACE))], [[APPROVE, true, heldWhy], true, 'approved · goes once 2 helpers finish']);
      if (window.NARROWGUARD) check(`the held approval's foot${W}: no button cut off`, NARROWGUARD.cut(footEl()), []);
      // a helper may hang: Send now sends the held approval now; it sits right after the helper button,
      // or, in a narrow pane with no room beside it, leads the row under Approve's
      const sn = q('#cvPane .cvp-foot .cm-sendnow'), snr = sn && sn.getBoundingClientRect(), hbr = hb().getBoundingClientRect();
      const apr = q('#cvPane .cvp-foot .cm-submit-btn').getBoundingClientRect();
      const placed = !sn ? false : window.NARROW ? Math.abs(snr.left - apr.left) < 1 && snr.top >= Math.max(apr.bottom, hbr.bottom) && snr.top - Math.max(apr.bottom, hbr.bottom) <= 12
        : snr.left - hbr.right >= 0 && snr.left - hbr.right <= 12 && Math.abs((snr.top + snr.bottom) / 2 - (hbr.top + hbr.bottom) / 2) < 2;
      check(`an approval held for the helpers${W}: Send now ${window.NARROW ? 'leads the row under Approve' : 'sits right after the helper button, on its row'}, in neutral ink, saying what it does`,
        [!!sn && words(sn), sn && sn.dataset.round, sn && sn.title, placed, !!sn && grey(getComputedStyle(sn).color), !!sn && inWindow(sn)],
        ['Send now', '2', 'Sends round 2 to the agent now, without waiting for its helpers', true, true, true]);
      const gh = await BUSYGUARD.check(footEl());
      check(`the held approval's foot${W}: each button keeps its box busy, its spinner and words inside it`, [gh.buttons.includes('Send now'), gh.out, BUSYGUARD.rest(footEl())], [true, [], []]);
      hb().click();
      await until(() => !!q('.cv-help-pop'), 3000);
      // (the runner asks for reduced motion: the fade is seen with motion on)
      CB.motion.reduced(false);
      const ghosts = watchGhosts();
      // the helpers end: the server sends the approval, and the button and its list go
      Object.assign(REVIEW.rounds[1], { queuedAt: '', delivered: 'typed', deliveredAt: iso(Date.now()) });
      DASH.status = 'pr-open';
      SESSION = { state: 'idle' };
      DASH.review = { round: 3, submitted: iso(now), queued: [], verdict: 'approved' };
      await CB.dash.refresh();
      await CB.reviews.load(SPACE, { maxAge: 0 });
      await until(() => !q('#cvPane .cvp-foot .cm-helpers'), 3000);
      check(`the last helper ended${W}: the approval went, the button faded out and is gone, and so is its list`, [ghosts(), !!q('#cvPane .cvp-foot .cm-helpers'), !!q('.cv-help-pop'), REVIEW.rounds[1].delivered], [true, false, false, 'typed']);

      // under reduced motion the spinner stands still and the button goes at once, with no fade
      CB.motion.reduced(true);
      await to('helpers');
      await until(() => !!hb(), 3000);
      const still = getComputedStyle(hb().querySelector('.ld-spin')).animationName;
      const quiet = watchGhosts();
      await to('none');
      await until(() => !q('#cvPane .cvp-foot .cm-helpers'), 3000);
      check(`reduced motion${W}: the helper button's spinner stands still, and it goes with no fade`, [still, quiet(), !!q('#cvPane .cvp-foot .cm-helpers')], ['none', false, false]);
      CB.motion.reduced(null);

      // one click on Send now sends the held approval past the helpers still at work, and it goes
      await to('held');
      await until(() => !!q('#cvPane .cvp-foot .cm-sendnow'), 3000);
      q('#cvPane .cvp-foot .cm-sendnow').click();
      await until(() => DELIVERS.length === 1, 5000);
      await CB.reviews.load(SPACE, { maxAge: 0 });
      await until(() => !q('#cvPane .cvp-foot .cm-sendnow'), 3000);
      check(`Send now${W}: one click sends the held approval though its helpers still work, and the foot holds it no more`,
        [DELIVERS, !!q('#cvPane .cvp-foot .cm-sendnow'), !!hb(), /goes to the agent once/.test(foot()[2])], [[2], false, true, false]);

      // bghold-escape: a stuck helper shows how long it has been quiet, and Approve anyway… in the list
      // opens the Approve dialog (the confirm), naming who still works on top; the approval goes past them
      await to('stuck');
      await until(() => !!hb(), 3000, false);
      if (hb()) hb().click();
      await until(() => !!q('.cv-help-pop .cv-help-anyway'), 3000, false);
      const ap = q('.cv-help-pop .cv-help-anyway');
      check(`a teammate quiet 25 minutes${W}: its row says so; the list offers Approve anyway…, inside the window`,
        [qa('.cv-help-pop .cv-help-row').map(r => [...r.children].map(words)), words(ap), !!ap && inWindow(ap), foot()],
        [[['fable-handoff', 'teammate', '40 min', 'quiet 25 min'], ['fable-ops-skills', 'teammate', '30 min']], 'Approve anyway…', true, [APPROVE, true, 'Its 2 helpers are still working (fable-handoff, fable-ops-skills) · you can approve once they finish']]);
      if (window.NARROWGUARD && q('.cv-help-pop')) check(`the list with Approve anyway…${W}: nothing cut off`, NARROWGUARD.cut(q('.cv-help-pop')), []);
      if (q('.cv-help-pop')) { const gp = await BUSYGUARD.check(q('.cv-help-pop')); check(`the list with Approve anyway…${W}: its button keeps its box busy, its spinner and words inside it`, [gp.buttons.includes('Approve anyway…'), gp.out, BUSYGUARD.rest(q('.cv-help-pop'))], [true, [], []]); }
      if (ap) ap.click();
      await until(() => !!q('.modal.rv-submit .rs-anyway'), 3000, false);
      const dlg = q('.modal.rv-submit'), picked = dlg && dlg.querySelector('input[name="rs-verdict"]:checked');
      check(`Approve anyway…${W} closes the list and opens the Approve dialog, who still works on top`,
        [!!q('.cv-help-pop'), words(dlg && dlg.querySelector('.rs-anyway')), picked && picked.value, !!dlg && inWindow(dlg.querySelector('.rs-anyway'))],
        [false, '2 helpers still working (fable-handoff, fable-ops-skills): they may still change files after this', 'approve', true]);
      if (dlg) dlg.querySelector('.ok').click();
      await until(() => SUBMITS.length === 1, 5000, false);
      check(`its approval${W} goes past the helpers (pastHelpers)`, SUBMITS.map(b => [b.verdict, b.pastHelpers]), [['approve', true]]);
      q('.modal.rv-submit')?.querySelector('.cancel')?.click();
      await until(() => !q('.modal.rv-submit'), 3000, false);
      // a ticket with PRs open: Submit anyway…
      await to('stuckPRs');
      await until(() => !!hb(), 3000, false);
      if (hb()) hb().click();
      await until(() => !!q('.cv-help-pop .cv-help-anyway'), 3000, false);
      check(`a ticket with a PR open${W}: the list offers Submit anyway…`, words(q('.cv-help-pop .cv-help-anyway')), 'Submit anyway…');
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await until(() => !q('.cv-help-pop'), 3000, false);
      // approved anyway while the agent's turn works: it waits for that turn alone, Send now by it
      await to('heldAnyway');
      const anyHeld = 'Approved · goes to the agent once its turn ends, without waiting for its helpers';
      await until(() => !!foot() && foot()[2] === anyHeld, 3000, false);
      check(`an approval made anyway, the agent's turn at work${W}: the foot says it waits for the turn alone, with Send now saying it goes into that turn`,
        [foot(), words(q('#cvPane .cvp-foot .cm-sendnow')), q('#cvPane .cvp-foot .cm-sendnow')?.dataset.round, q('#cvPane .cvp-foot .cm-sendnow')?.title], [[APPROVE, true, anyHeld], 'Send now', '2', 'Sends round 2 to the agent now: it takes it once its turn ends']);
      if (window.NARROWGUARD) check(`the foot of an approval made anyway${W}: no button cut off`, NARROWGUARD.cut(footEl()), []);

      // the busy guard lets a button rest with a spinner only if it says so (data-spins), drawn in ink,
      // and as many once its work is over; each case a stand-in button of its own
      if (!window.NARROW) {
        const guard = async (html, setup) => {
          const box = Object.assign(document.createElement('div'), { innerHTML: html });
          box.style.cssText = 'position:fixed;left:20px;top:20px;padding:8px;background:var(--bg)';
          document.body.append(box);
          if (setup) setup(box.querySelector('button'));
          const g = await BUSYGUARD.check(box);
          box.remove();
          return g.out.map(l => l.replace(/^.*?: (?:Parked|Hidden|Lost|Spins): /, ''));
        };
        const SPIN = '<span class="ld-spin" aria-hidden="true"></span>';
        check('the busy guard: an unmarked button parked with a spinner at rest fails',
          await guard(`<button type="button">Parked${SPIN}</button>`), ['a spinner at rest']);
        check('the busy guard: a marked button whose resting spinner is see-through fails',
          await guard(`<button type="button" data-spins>Hidden<span class="ld-spin" aria-hidden="true" style="opacity:0"></span></button>`),
          ['its resting spinner is drawn in no ink (hidden, see-through or transparent)']);
        check('the busy guard: a marked button that loses its resting spinner to its work fails',
          await guard(`<button type="button" data-spins style="width:80px">Lost${SPIN}</button>`, b => {
            const rest = b.querySelector('.ld-spin');
            new MutationObserver(() => { if (b.classList.contains('is-busy')) rest.remove(); }).observe(b, { attributes: true, attributeFilter: ['class'] });
          }), ['it is not as it was (spinner, is-busy, aria-busy or off left)', 'it is not as it was (spinner, is-busy, aria-busy or off left)']);
        check('the busy guard: a marked button resting with its spinner in ink passes',
          await guard(`<button type="button" data-spins>Spins${SPIN}</button>`), []);
      }
      check('the page threw no error', ERRORS, []);
    } catch (err) { OUT.error = String((err && err.stack) || err); } finally {
      OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
      q('#out').textContent = JSON.stringify(OUT);
    }
  });
})();
