'use strict';
// hiddendprsfitcases.js: w127i, the Merge tab's head in the PRs pane in its right slot, run in
// hiddend-prsfit.html (index.html on roundsstub.js and prsbackstub.js) at its own width and, framed by
// run.mjs, at 412 and 380 (narrow.js): the geometry where the W127 walk found the off "Not running"
// past the window with no scroll to reach it. The two PRs found, approved and green, nothing merged
// yet: the head's five buttons stand; none lies past the pane or the window, none is cut (NARROWGUARD),
// and where they do not fit on one line the off ones give way, Merge 2 in order staying. It writes
// {cases: [{label, ok, got, want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'ok'); return false; } await sleep(30); } return true; }
  const q = (s, root = document) => root.querySelector(s);
  const qa = (s, root = document) => [...root.querySelectorAll(s)];
  const words = el => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
  const W = () => window.NARROW || innerWidth;
  const pp = () => q('#rpPRs');
  const btn = () => q('.vstrip [data-rtool="prs"]');
  const acts = () => qa('.ps-head .ps-acts button', pp());
  const drawn = () => acts().filter(b => b.getClientRects().length).map(words);
  // past lists the head's buttons drawn past the pane or the window, by their words and title
  const past = () => {
    const p = pp().getBoundingClientRect();
    return acts().filter(b => b.getClientRects().length).filter(b => { const r = b.getBoundingClientRect(); return r.left < Math.max(0, p.left) - 0.5 || r.right > Math.min(innerWidth, p.right) + 0.5; })
      .map(b => `${words(b)} (${b.title}) at ${Math.round(b.getBoundingClientRect().left)}–${Math.round(b.getBoundingClientRect().right)}, pane ${Math.round(p.left)}–${Math.round(p.right)}, window ${innerWidth}`);
  };

  addEventListener('DOMContentLoaded', async () => {
    try {
      const { SPACE, API, WEB } = PRSB;
      await until(() => READY && S.pid === 'acme-12' && !!CB.reviews.state(SPACE));
      await until(() => !!btn() && !!btn().offsetParent, 8000, 'the PRs button');
      PRSB.found = [API, WEB];
      PRSB.status[API] = { ...PRSB.status[API], checks: 'green', failing: [], reviewDecision: 'APPROVED' };
      PRSB.status[WEB] = { ...PRSB.status[WEB], checks: 'green', failing: [], reviewDecision: 'APPROVED' };
      btn().click();
      await until(() => pp() && (q('.pa-empty [data-pp="find"]', pp()) || qa('.pp-pr', pp()).length), 8000, 'the PRs pane');
      if (q('.pa-empty [data-pp="find"]', pp())) q('.pa-empty [data-pp="find"]', pp()).click();
      await until(() => !!q('.pp', pp()) && (q('.pp', pp()).dataset.tab === 'merge' || qa('.pp-pr', pp()).length === 2), 8000, 'the two PRs found');
      CB.prs.tab('merge');
      await until(() => acts().length === 5, 8000, 'the Merge tab\'s five buttons');
      await sleep(250);
      const merge = drawn().find(x => /^Merge \d+ in order$/.test(x));
      check(`at ${W()}: the PRs pane is in the right slot, on Merge, its five buttons standing, Merge 2 in order on`,
        [!!pp().closest('#rpanel'), acts().map(words), acts().filter(b => !b.disabled).map(words)],
        [true, ['Ready for review', 'Merge 2 in order', 'Not running', 'Try again', 'Send to the agent'], ['Merge 2 in order']]);
      check(`at ${W()}: w127i no button of the Merge head lies past the pane or the window ("Not running" among them)`, past(), []);
      check(`at ${W()}: w127i nothing in the PRs pane is cut off by its room (NARROWGUARD.cut)`, NARROWGUARD.cut(pp()), []);
      check(`at ${W()}: w127i ${window.NARROW ? 'the off ones give way, Merge 2 in order staying' : 'Merge 2 in order drawn, and every one drawn stays inside'}`,
        window.NARROW ? drawn() : [!!merge], window.NARROW ? ['Merge 2 in order'] : [true]);
      check('the page threw no error', (window.ERRORS || []).slice(), []);
    } catch (err) {
      OUT.error = String((err && err.stack) || err);
    }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    q('#out').textContent = JSON.stringify(OUT);
  });
})();
