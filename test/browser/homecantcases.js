'use strict';
// homecantcases.js: a stopped agent whose Resume the server refuses (the dashboard ticket's
// resumeCant, w129a) is offered Start session… on Home and in its header, never a Resume that fails:
// nt-tidy-docs, its session gone with the restart, its conversation's directory gone. The control:
// the same ticket with its directory back says Resume. It writes {cases: [{label, ok, got, want}],
// error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(50); } return true; }
  const WHY = "the conversation's directory, ~/ws/nt-tidy-docs/docs, is gone, and claude --resume only continues it from there";
  window.CANT = 'no-directory';
  // nt-tidy-docs's agent was stopped by a restart: no session running, the ledger's one exited
  DASH_TWEAKS.push(d => {
    d.sessions = d.sessions.filter(s => s.id !== 'snt');
    d.tickets = d.tickets.map(t => (t.key !== 'nt-tidy-docs' ? t : { ...t, resumeCant: CANT, resumeWhy: CANT ? WHY : '',
      sessions: [{ id: '3f2a9c1e-0000-4000-8000-000000000001', agent: 'claude', ticket: 'nt-tidy-docs', state: 'exited', detail: 'process gone', resume: 'claude --resume 3f2a9c1e-0000-4000-8000-000000000001', lastActive: new Date(Date.now() - 3600e3).toISOString() }] }));
  });
  const home = s => document.querySelector('#tabview section[data-tab="home"] ' + s);
  const P = () => OV.P.nt;
  const stoppedRow = () => homeutil.rows(CB.asks.list(), CB.inventory.all(), { sessions: CB.ws.dashData().sessions, inbox: CB.today.inbox() }).groups.flatMap(g => g.rows).find(r => r.kind === 'stopped' && r.path === P()) || null;
  const said = () => {
    const r = stoppedRow(), el = r && home(`.hm-row[data-key="${CSS.escape(r.id)}"] .hm-verb`), p = CB.shell.primary.current(P());
    return { verb: r && r.verb, text: r && r.text, tip: r && r.tip, button: el ? el.dataset.verb : '', primary: p ? p.id : '' };
  };

  addEventListener('DOMContentLoaded', async () => {
    try {
      await until(() => READY && CB.ws.dashData() && CB.inventory.get(P()), 20000, 'the page is up');
      CB.shell.tabs.show('home');
      await until(() => !!stoppedRow() && !!home('.hm-row .hm-verb[data-verb="Start session…"]'), 20000, 'the stopped row with Start session…');
      check('directory gone: Home and the header offer Start session…, saying why, never Resume', said(),
        { verb: 'Start session…', text: "Can't resume · directory gone · during Implement", tip: `Opens nt-tidy-docs; its header's button starts a new session: ${WHY}`, button: 'Start session…', primary: 'start' });
      CANT = '';
      await CB.dash.refresh();
      await until(() => !!stoppedRow() && stoppedRow().verb === 'Resume' && !!home('.hm-row .hm-verb[data-verb="Resume"]'), 20000, 'the stopped row with Resume');
      check('its directory back: Resume', said(),
        { verb: 'Resume', text: 'Agent stopped · during Implement', tip: "Opens nt-tidy-docs; its header's button resumes it", button: 'Resume', primary: 'resume' });
      check('no page errors', ERRORS, []);
    } catch (e) { OUT.error = String((e && e.stack) || e); }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT);
  });
})();
