'use strict';
// handoff.js: the ticket's hand-off file (<KEY>-review.md, GET /api/tickets/docs) read for the Ticket
// pane and the stepper. The pane's Overview shows the hand-off itself (ticketpane.js handoffHTML);
// this adds the one part of it that waits on the user: the question it left open, as an ask under
// the ticket's head at every tier, with Answer… and the composer, which the header's primary (Decide
// R-04, handoff-decide) opens. Walk the change of the Overview's hand-off runs here too. handoffutil
// parses.
(() => {
  const U = handoffutil;
  const POLL = 15000;          // ms between two reads of the docs while the pane shows
  const pane = $('#rpTicket');
  const docs = new Map();      // ticket key → {at, handoff: {markdown, modified, name, path} | null, ask}
  // wordsOf is a criterion in words, as the Ticket pane's rows say it, for the question that names it.
  const wordsOf = id => (CB.ticketPane && CB.ticketPane.words ? CB.ticketPane.words(id) : '');
  // shownOf is the id the Ticket pane lists a criterion under, which the question names.
  const reEsc = t => String(t).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const shownOf = id => (CB.ticketPane && CB.ticketPane.shown ? CB.ticketPane.shown(id) : id);
  let timer = 0, page = null;

  const ticketKey = () => (CB.rp && typeof CB.rp.ticket === 'function' ? CB.rp.ticket() : '');
  const showing = () => !!CB.rp && CB.rp.visible() && CB.rp.active() === 'ticket';
  const inlineHTML = U.inlineHTML;

  async function read(key, force = false) {
    const e = docs.get(key) || { at: 0, handoff: null, ask: null };
    docs.set(key, e);
    if (e.ask) return e.ask;
    if (!force && Date.now() - e.at < POLL) return e;
    e.ask = fetch('/api/tickets/docs?' + new URLSearchParams({ key })).then(r => (r.ok ? r.json() : null)).catch(() => null).then(j => {
      e.ask = null;
      e.at = Date.now();
      if (j) e.handoff = j.handoff && j.handoff.markdown ? j.handoff : null;
      return e;
    });
    return e.ask;
  }

  // load reads the hand-off of ticket key for a card of a workspace not shown, whose chip's primary
  // (Decide R-02, handoff-decide) is the question it left open: one request, none while the last is
  // fresh (POLL). True when what it says changed, the primaries told (Z4-22).
  const docSig = key => { const e = docs.get(key); return e && e.handoff ? `${e.handoff.modified}\n${e.handoff.markdown}` : ''; };
  async function load(key) {
    if (!key) return false;
    const was = docSig(key);
    await read(key);
    if (docSig(key) === was) return false;
    if (CB.emit) CB.emit('primary', { id: 'handoff-decide' });
    return true;
  }

  function info(key) {
    const e = key && docs.get(key);
    if (!e || !e.handoff) return null;
    if (!e.parsed || e.parsedOf !== e.handoff.modified) { e.parsed = U.parseHandoff(e.handoff.markdown); e.parsedOf = e.handoff.modified; }
    return { key, doc: e.handoff, h: e.parsed };
  }

  // ensurePage puts the question's place under the ticket's head (the pane's .tp: head, meta, then
  // this), wherever the pane drew it anew.
  function ensurePage() {
    const tp = pane && pane.querySelector('.tp'), meta = tp && tp.querySelector(':scope > .tp-meta');
    if (!meta) return null;
    if (!page) {
      page = document.createElement('section');
      page.className = 'ho-page hidden';
      page.setAttribute('aria-label', 'The hand-off\'s open question');
    }
    if (meta.nextElementSibling !== page) meta.after(page);
    return page;
  }

  function questionHTML(i) {
    const q = U.openQuestion(i.h, wordsOf, shownOf);
    if (!q) return '';
    return `<div class="ho-ask" data-ref="${esc(q.ref)}"><span class="st" data-st="you"></span><div class="ho-qt"><b${q.shown && q.shown !== q.ref ? ` title="${esc(q.ref)} in the hand-off"` : ''}>${q.ref ? `Question ${esc(q.shown || q.ref)}` : 'Question'}</b> · ${inlineHTML(q.text.replace(new RegExp(`^(?:${reEsc(q.shown || q.ref)}\\s*(?:\\(${reEsc(q.ref)}\\))?|${reEsc(q.ref)})\\s*[:—–-]\\s*`), ''))}</div>` +
      `<button class="tbtn" data-ho="answer" title="Answer in your words: the agent gets it as a message">Answer…</button></div><div class="ho-composer"></div>`;
  }

  // draw shows the open question under the head, unless the Ticket pane already asks it (its Next
  // row and its criterion: CB.ticketPane.asks) and no answer is being written.
  function draw({ force = false } = {}) {
    const el = ensurePage();
    if (!el) return;
    if ($('.ho-composer > *', el)) return;
    const i = info(ticketKey()), q = i && U.openQuestion(i.h, wordsOf, shownOf), said = !force && q && CB.ticketPane && CB.ticketPane.asks && CB.ticketPane.asks(q.ref);
    const html = i && !said ? questionHTML(i) : '';
    el.classList.toggle('hidden', !html);
    if (el._html !== html) { el._html = html; el.innerHTML = html; }
  }

  function answer() {
    draw({ force: true });
    const key = ticketKey(), i = info(key), el = ensurePage(), host = el && $('.ho-composer', el), q = i && U.openQuestion(i.h, wordsOf, shownOf);
    if (!host || !q) return;
    if (!CB.reviews || !CB.reviews.composer) return;
    const id = `handoff:${key}:${q.ref || 'question'}`;
    host.replaceChildren(CB.reviews.composer({
      title: q.ref ? `Answer ${q.shown || q.ref}` : 'Answer the question', placeholder: 'Your answer, in your words', draft: false,
      onSave: async text => {
        const r = (await CB.asks.answer({ ids: [id], choices: { [id]: { text } }, key, ref: q.ref })) || { status: 'failed' };
        host.replaceChildren();
        if (r.status === 'failed') toast("The answer did not reach the agent: open the agent's terminal and answer there", 5000);
        else toast(r.status === 'queued' ? 'Answer queued for the agent' : 'Answer sent to the agent');
        draw();
      },
      onCancel: () => { host.replaceChildren(); draw(); },
    }));
    const ta = host.querySelector('textarea');
    if (ta) ta.focus({ preventScroll: true });
  }

  const ACTS = {
    walk: () => { if (CB.walk) CB.walk.open(); else CB.panes.show('walkthrough', 'handoff'); },
    answer,
  };

  // openShipped opens a file the hand-off names by its path, in the editor beside the pane.
  function openShipped(a) {
    const path = a.dataset.hoFile, line = +a.dataset.line || 0;
    const go = () => Promise.resolve(openFile(path, line ? { line: line - 1, center: true } : {})).catch(() => CB.notify.fail({ text: `Could not open ${path}` }));
    if (CB.pane && CB.pane.reveal) CB.pane.reveal(go); else go();
  }

  pane.addEventListener('click', e => {
    const f = e.target.closest('[data-ho-file]');
    if (f) { e.preventDefault(); e.stopPropagation(); openShipped(f); return; }
    const b = e.target.closest('[data-ho]');
    if (b && !b.disabled && ACTS[b.dataset.ho]) { e.stopPropagation(); ACTS[b.dataset.ho](); }
  });

  async function look() {
    clearTimeout(timer);
    const key = ticketKey();
    if (!key) { draw(); return; }
    await read(key, true);
    if (ticketKey() === key) draw();
    if (CB.emit) CB.emit('primary', { id: 'handoff-decide' });
    if (showing()) timer = setTimeout(look, POLL);
  }

  function follow() {
    const key = ticketKey();
    if (key && !docs.has(key)) read(key).then(() => { draw(); if (CB.emit) CB.emit('primary', { id: 'handoff-decide' }); });
    if (showing()) { draw(); look(); } else clearTimeout(timer);
  }

  CB.on('pane', d => { if (!d || d.slot === 'right') follow(); });
  CB.on('workspace', () => queueMicrotask(follow));
  CB.on('dashboard', () => { const key = ticketKey(); if (key && !docs.has(key)) follow(); });
  if (pane) new MutationObserver(() => { if (info(ticketKey()) && (!page || !page.isConnected)) draw(); }).observe(pane, { childList: true, subtree: true });

  if (CB.shell) CB.shell.primary.register({
    id: 'handoff-decide', order: 40,
    applies: item => { const i = item && item.key ? info(item.key) : null; return !!i && !!U.openQuestion(i.h, wordsOf, shownOf); },
    label: item => { const q = U.openQuestion(info(item.key).h, wordsOf, shownOf); return q.ref ? `Decide ${q.shown || q.ref}` : 'Answer the question'; },
    consequence: () => 'Opens the hand-off\'s open question to answer; the agent gets your answer',
    next: item => { const q = U.openQuestion(info(item.key).h, wordsOf, shownOf); return q.ref ? `You: decide ${q.shown || q.ref}` : 'You: answer the hand-off\'s open question'; },
    run: item => {
      if (CB.rp) CB.rp.show('ticket');
      read(item.key).then(() => { draw(); answer(); });
    },
  });

  const primaryNamed = id => () => { const p = CB.shell.primary.current(); return !!p && p.id === id; };
  const runPrimary = () => { const p = CB.shell.primary.current(); if (p && !p.disabled) p.run(); };
  for (const cmd of [
    { id: 'plan.sendAnswers', title: 'Plan: Send the answers to the plan\'s decisions', keywords: 'decisions decide plan answers', icon: 'command', effect: 'write', writes: ['terminal'], when: primaryNamed('plan-answers'), run: runPrimary },
    { id: 'handoff.decide', title: 'Hand-off: Answer the open question', keywords: 'decide question hand-off handoff', icon: 'command', when: primaryNamed('handoff-decide'), run: runPrimary },
    { id: 'handoff.show', title: 'Hand-off', subtitle: 'In the Ticket pane', section: 'Places', keywords: 'hand-off handoff summary ticket', icon: 'view', when: () => !!info(ticketKey()), run: () => { CB.panes.show('ticket', 'handoff'); } },
  ]) if (CB.palette && CB.palette.register) CB.palette.register(cmd);

  // The stepper's notes for plan, QA and review (FB03 "Plan · v1 ready", FB05 "QA · QA run 4", FB06
  // "QA run 10 done", FB07 "Review · ready for you"), from the plan shown, the QA listing and the
  // ticket's review rounds. It runs after CREW's enricher, so its notes win for those steps.
  const ticketRow = (dash, key) => ((dash && dash.tickets) || []).find(t => t && t.key === key) || null;
  function stepFacts(it, dash) {
    const plan = CB.plan && CB.plan.stage ? CB.plan.stage() : null, row = ticketRow(dash, it.key);
    return {
      planVersion: plan && plan.key === it.key ? plan.version || '' : '',
      qa: CB.artifacts && CB.artifacts.stageOf ? CB.artifacts.stageOf(it.key) : null,
      round: row && row.review ? +row.review.round || 0 : 0,
      handoff: !!info(it.key),
    };
  }
  if (CB.inventory) CB.inventory.addEnricher('planqa-notes', (it, ctx) => {
    if (!it.key || it.kind === 'review' || it.kind === 'review-request' || !it.stage || !Array.isArray(it.stage.steps)) return;
    const notes = U.stepNotes(it.stage.cur, stepFacts(it, ctx && ctx.dash));
    for (const s of it.stage.steps) if (notes[s.id]) s.note = notes[s.id];
  });
  let notesSig = '';
  const notesChanged = () => {
    const key = ticketKey(), plan = CB.plan && CB.plan.stage ? CB.plan.stage() : null, qa = key && CB.artifacts && CB.artifacts.stageOf ? CB.artifacts.stageOf(key) : null;
    const sig = JSON.stringify([key, plan && plan.key, plan && plan.version, qa && qa.run, qa && !!qa.live, !!info(key)]);
    if (sig !== notesSig) { notesSig = sig; if (CB.inventory && CB.inventory.refresh) CB.inventory.refresh(); }
  };
  for (const ev of ['primary', 'qa-stage']) CB.on(ev, () => queueMicrotask(notesChanged));

  CB.handoff = {
    // info is the hand-off of the ticket shown, parsed (handoffutil.parseHandoff), null without one
    info: () => { const i = info(ticketKey()); return i ? i.h : null; },
    refresh: () => look(),
    load,
  };
})();
