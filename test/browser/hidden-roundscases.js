'use strict';
// hidden-roundscases.js: the hidden-buttons sweep (w127e) on a ticket space's Rounds pane, run in
// hidden-rounds.html (run.mjs). What the state rules out keeps its place, off, saying why in plain
// words (its tooltip, or its second line in a menu), and a click on it does nothing: the drafting
// line with no drafts; a round's What was sent with none recorded; a comment's Reopen when it is not
// resolved here; File Jira follow-ups… with none declined, or on an older round; Open all with no
// file changed; a check's Copy output with no output kept; the round's menu rows. The review is
// changed before the app reads it: round 1 has no feedback file, a declined comment and a check with
// no output; a resolved comment from GitHub; no draft; every round's diff empty. It writes
// {cases: [{label, ok, got, want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label: `w127e: ${label}`, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(20); } return true; }
  const q = s => document.querySelector(s);
  const qa = s => [...document.querySelectorAll(s)];
  const words = el => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
  // off is a control as [its words, off, why]
  const off = el => (el ? [words(el), el.disabled === true, el.title] : null);
  const menuRows = () => qa('.cb-menu .cb-mi').map(r => [words(r.querySelector('.cb-mlabel')), r.classList.contains('disabled'), words(r.querySelector('.cb-mdesc'))]);

  const { SPACE } = ROUNDS, iso = t => new Date(t).toISOString(), hour = 3600e3, now = Date.now();
  const [r1] = REVIEW.rounds;
  r1.feedback = '';
  r1.comments = ['c1', 'c5'];
  r1.outcome = { ...r1.outcome, results: [{ name: 'vitest', kind: 'test', state: 'pass', summary: '63 passed' }] };
  REVIEW.comments = REVIEW.comments.filter(c => c.id !== 'c4');
  REVIEW.comments.find(c => c.id === 'c1').resolution = { declined: true, did: 'Not in this ticket.' };
  REVIEW.comments.push({ id: 'c5', file: 'api/store.go', side: 'new', start: 20, end: 20, anchor: 'x', body: 'Name the error.', status: 'resolved', round: 1,
    created: iso(now - 30 * hour), updated: iso(now - 30 * hour), github: { url: 'https://github.com/acme/api/pull/7#discussion_r5' } });
  // every round's diff answered empty: no file changed
  const real = window.fetch;
  window.fetch = async (url, opts) => {
    const r = await real(url, opts);
    if (!/\/api\/reviews\/rounds\/changes/.test(String(url))) return r;
    const j = await r.json(), empty = c => ({ ...c, repos: (c.repos || []).map(x => ({ ...x, files: [] })) });
    return new Response(JSON.stringify(j.changes ? { changes: j.changes.map(empty) } : empty(j)), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };

  addEventListener('DOMContentLoaded', async () => {
    try {
      await until(() => window.READY && !!CB.reviews.state(SPACE), 30000, 'the app is ready');
      const opened = [], asked = [], updates = [];
      window.openFile = async p => { opened.push(p); };
      if (CB.agent) CB.agent.askAbout = o => { asked.push(o); };
      const realUpdate = CB.reviews.update;
      CB.reviews.update = (...a) => { updates.push(a); return realUpdate(...a); };
      CB.panes.show('rounds');
      const rb = n => q(`#rpRounds .rd-rb[data-id="${n}"]`), view = () => q('#rpRounds .pa-drill'), chip = id => q(`#rpRounds .pa-drill-bar [data-pa-dv="${id}"]`);
      await until(() => !!rb(1) && !!rb(2), 10000, 'the rounds are listed');

      // ---- the drafting line with no drafts
      const drafting = () => q('#rpRounds .rd-drafting');
      check('the list keeps the drafting line with no drafts, off, saying why', [words(drafting() && drafting().querySelector('.m')), drafting() && drafting().disabled, drafting() && drafting().title],
        ['Drafting round 3 · no drafts', true, 'No drafts yet: comment in the diff, and they collect in Comments']);
      const right = CB.panes.active('right');
      drafting().click();
      await sleep(100);
      check('a click on it does nothing: Comments is not shown', CB.panes.active('right'), right);

      // ---- the round's menu: rows it rules out are drawn off, why their second line
      rb(1).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 200, clientY: 200 }));
      await until(() => qa('.cb-menu .cb-mi').length > 0, 5000, 'the round\'s menu opens');
      const rows = menuRows();
      check('round 1\'s menu: What was sent and Open all changes off, why their second line',
        rows.filter(r => r[1]), [['What was sent', true, 'Not recorded for this round'], ['Open all changes', true, 'Not recorded: the round went out before Workbench kept its code']]);
      const sentRow = qa('.cb-menu .cb-mi').find(r => words(r.querySelector('.cb-mlabel')) === 'What was sent');
      check('an off row says why in its tooltip too', sentRow.title, 'Not recorded for this round');
      sentRow.click();
      await sleep(100);
      check('a click on an off menu row does nothing', opened, []);
      CB.menu.close();
      await sleep(100);

      // ---- round 1's detail: What was sent off, its comments' Reopen, follow-ups, its checks
      rb(1).click();
      await until(() => !!view() && !!chip('note'), 10000, 'round 1\'s detail');
      chip('note').click();
      await until(() => !!q('#rpRounds .pa-drill [data-rd="feedback"]'), 5000, 'the Sent section');
      const fb = q('#rpRounds .pa-drill [data-rd="feedback"]');
      check('Note: What was sent stays, off, when the round kept no feedback file', off(fb), ['What was sent', true, 'Not recorded for this round']);
      fb.click();
      await sleep(100);
      check('a click on it opens nothing', opened, []);

      chip('comments').click();
      const crow = id => q(`#rpRounds .pa-drill .pa-cr[data-id="${id}"]`);
      await until(() => !!crow('c1') && !!crow('c5'), 5000, 'round 1\'s comments');
      const fu = () => q('#rpRounds .pa-drill [data-rd="followups"]');
      check('Comments of an older round: File Jira follow-ups… off, follow-ups are filed from the newest', off(fu()), ['File 1 Jira follow-up…', true, 'Follow-ups are filed from the newest round']);
      fu().click();
      await sleep(100);
      check('a click on it asks the agent nothing', asked, []);
      crow('c5').querySelector('.tp-cr').click();
      await until(() => !!crow('c5').querySelector('[data-rd="reopen"]'), 5000, 'c5 open');
      const ro = crow('c5').querySelector('[data-rd="reopen"]');
      check('a comment resolved on GitHub: Reopen off, reopen it there', off(ro), ['Reopen', true, 'Resolved on GitHub: reopen it there']);
      ro.click();
      await sleep(100);
      check('a click on it changes nothing', updates, []);
      crow('c1').querySelector('.tp-cr').click();
      await until(() => !!crow('c1').querySelector('[data-rd="reopen"]'), 5000, 'c1 open');
      check('a comment resolved here: Reopen on', [off(crow('c1').querySelector('[data-rd="reopen"]'))[1]], [false]);

      chip('checks').click();
      await until(() => !!q('#rpRounds .rd-ck'), 5000, 'round 1\'s checks');
      q('#rpRounds .rd-ck .tp-cr').click();
      await until(() => !!q('#rpRounds .rd-ck [data-rd="copyout"]'), 5000, 'the check open');
      const co = q('#rpRounds .rd-ck [data-rd="copyout"]');
      let copied = 0;
      const clip = navigator.clipboard && navigator.clipboard.writeText;
      if (navigator.clipboard) navigator.clipboard.writeText = async () => { copied++; };
      co.click();
      await sleep(100);
      if (navigator.clipboard) navigator.clipboard.writeText = clip;
      check('a check with no output kept: Copy output off, saying why; a click copies nothing', [...off(co), copied], ['Copy output', true, 'No output was kept for this check', 0]);

      // ---- round 2 (the newest): no comment declined; its diff empty
      q('#rpRounds [data-pa-drill="next"]').click();
      await until(() => words(q('#rpRounds .pa-crumb')).includes('Round 2'), 5000, 'round 2\'s detail');
      chip('comments').click();
      await until(() => !!fu(), 5000, 'round 2\'s comments');
      check('Comments of the newest round, none declined: File Jira follow-ups… off, saying so', off(fu()), ['File Jira follow-ups…', true, 'The agent declined no comments in this round']);
      await until(() => !!crow('c2'), 5000, 'c2');
      crow('c2').querySelector('.tp-cr').click();
      await until(() => !!crow('c2').querySelector('[data-rd="reopen"]'), 5000, 'c2 open');
      check('a comment not resolved: Reopen off, it is still open', off(crow('c2').querySelector('[data-rd="reopen"]')), ['Reopen', true, 'Not resolved: it is still open']);
      chip('changes').click();
      await until(() => !!q('#rpRounds .pa-drill [data-rd="inchanges"]'), 10000, 'round 2\'s changes');
      const oa = q('#rpRounds .pa-drill [data-rd="inchanges"]'), cv = CB.roundView ? JSON.stringify(CB.roundView.get(SPACE)) : '';
      check('Changes with no file changed: Open all off, saying so', off(oa), ['Open all', true, 'No file changed in this round']);
      oa.click();
      await sleep(100);
      check('a click on it opens no diff', CB.roundView ? JSON.stringify(CB.roundView.get(SPACE)) : '', cv);
      check('the page threw no error', ERRORS, []);
    } catch (err) { OUT.error = String((err && err.stack) || err); }
    if (!OUT.error) OUT.error = (window.ERRORS || []).join('\n') || null;
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT);
  });
})();
