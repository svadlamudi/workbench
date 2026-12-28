'use strict';
// hiddendticketcases.js: w127d, the hidden-buttons sweep, for the Ticket pane (ticketpane.js), run in
// hiddend-ticket.html on ticketstub.js's nt-export-retries (a plan and a hand-off) and ACME-12 (neither).
// Each case is a row of the survey (qa/o-chrome/w127-hidden-survey.md, section 4): the button stands in
// the state that used to hide it, off, with why as its tooltip or its status as its label, and a click
// on it does nothing and sends nothing. It writes {cases: [{label, ok, got, want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(20); } return true; }
  const pane = () => document.querySelector('#rpTicket');
  const $1 = s => pane().querySelector(s);
  const words = el => (el ? el.textContent.replace(/\s+/g, ' ').trim() : null);
  const off = el => (el ? [words(el), !!el.disabled, el.getAttribute('title') || ''] : ['not drawn']);
  // SENT counts what the page sends the server (any request but a read)
  let SENT = 0;
  const was = window.fetch;
  window.fetch = (input, init) => { if (String((init && init.method) || (input && input.method) || 'GET').toUpperCase() !== 'GET') SENT++; return was(input, init); };
  const quiet = async el => { if (!el) return 'not drawn'; const n = SENT; el.click(); await sleep(200); return SENT === n; };
  const open = async path => { await CB.inventory.activate(path); await until(() => (CB.ws.active() || {}).path === path); CB.panes.show('ticket'); };

  addEventListener('DOMContentLoaded', async () => {
    try {
      const { P } = TICKET;
      await until(() => READY && CB.ws.dashData() && S.pid === 'nt');
      await until(() => CB.inventory.get(P.nt) && CB.inventory.get(P.a12));
      CB.panes.show('ticket');
      await until(() => !!$1('.tp-title') && !!$1('.tp-repos'));
      CB.ticketPane.show('overview');
      await until(() => !!$1('.tp-plan[data-tp="plan"]') && !!$1('[data-ho="walk"]'));
      check('ticketpane.js:154 with a plan, its row is on and names it', [words($1('.tp-plan[data-tp="plan"] .tp-t')), $1('.tp-plan[data-tp="plan"]').disabled], ['plan-v2', false]);
      check('ticketpane.js handoffHTML: with a hand-off, Walk the change is on', $1('[data-ho="walk"]').disabled, false);

      await open(P.a12);
      await until(() => /ACME-12/.test(words($1('.tp-key')) || '') && !!$1('.tp-plan[data-tp="plan"]') && !!$1('[data-ho="walk"]'), 20000, 'ACME-12\'s Overview with its plan row and Walk the change');
      CB.ticketPane.show('overview');
      const plan = $1('.tp-plan[data-tp="plan"]'), walk = $1('[data-ho="walk"]');
      check('ticketpane.js:154 no plan yet: its row stands, off, "No plan yet", saying why', off(plan), ['No plan yet', true, 'No plan yet: the ticket session writes it as it plans the work']);
      const shown = CB.panes.active('right');
      check('ticketpane.js:154 a click on "No plan yet" opens no Plan pane and sends nothing', [await quiet(plan), CB.panes.active('right')], [true, shown]);
      check('ticketpane.js handoffHTML: no hand-off yet: Walk the change stands, off, saying why', off(walk), ['Walk the change', true, 'No hand-off yet: the agent writes it once its work is reviewed']);
      check('ticketpane.js handoffHTML: a click on that Walk the change opens nothing and sends nothing', [await quiet(walk), CB.panes.active('right'), !!document.querySelector('.modal:not(.hidden)')], [true, shown, false]);
    } catch (e) {
      OUT.error = String(e && e.stack || e);
    }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT);
  });
})();
