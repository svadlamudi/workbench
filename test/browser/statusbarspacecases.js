'use strict';
// statusbarspacecases.js: the browser test of the status bar and the Changes head's Pull in the two
// workspaces that are no ticket's own, opened for real. statusbarstack.html (stackstub.js): the
// ticket's space ACME-12, two commits behind, shows "Pull 2" in its head after the branch and its
// base; a group of its stack shows no Pull, its head the branch and its base with no room kept for it,
// and the bar the branch, no Compare and no Pull; back on the space, Pull is back in its place.
// statusbarreview.html (overviewstub.js, wsscopesstub.js): a review space shows no Pull, its head the
// branch and its base, the bar no Compare and no Pull. In the 412px and 380px frames the same, nothing
// in the head or the bar cut off. It writes {cases: [{label, ok, got, want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(30); } return true; }
  const q = s => document.querySelector(s);
  const words = el => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
  const shown = el => !!el && el.getClientRects().length > 0 && getComputedStyle(el).display !== 'none';
  const bar = () => q('#statusbar'), pull = () => q('#tbPull'), hd = () => q('#viewChanges .tp-head');
  const pullOn = () => !pull().classList.contains('hidden');
  const key = () => q('#viewChanges .tp-head .tp-key');
  // head is the Changes head as read: its branch and base, whether Pull shows, and whether it sits
  // right after the name
  const head = () => [words(q('#viewChanges .cvp-bn')), words(q('#viewChanges .cvp-base')), pullOn(), pull().parentElement === hd() && pull().previousElementSibling === key()];
  const barSays = () => [bar().contains(q('#tbBase')), bar().contains(pull()), /Compare with|Pull/.test(words(bar()))];
  const cut = () => [...NARROWGUARD.cut(bar()), ...NARROWGUARD.cut(hd())];
  // keyFills says the head's name has the head's whole room: the grid's tracks for Pull and the
  // review's progress take none, and the name spans its own
  const keyFills = () => {
    const [own, ...rest] = getComputedStyle(hd()).gridTemplateColumns.split(' ');
    return rest.every(t => t === '0px') && Math.abs(key().getBoundingClientRect().width - parseFloat(own)) <= 0.5;
  };

  // the stack's page answers every workspace 2 commits behind, a group too, as a server might: only
  // the app's own rule (CB.pullMain.applies, changes.js ticketSpace) keeps Pull off a group
  if (window.STACK && window.EXTRA_ROUTES) EXTRA_ROUTES['GET /api/workspace/main-status'] = () => ({ repos: [{ name: 'api', branch: 'me/ACME-12-x', behind: 2, offers: [{ strategy: 'rebase' }], default: 'rebase' }] });

  async function stack() {
    const { SPACE, ROOT } = STACK, G2 = ROOT + '/G2';
    await until(() => pullOn() && words(pull().querySelector('.cv-pull-n')) === '2', 8000, 'the space shows Pull 2');
    check('the ticket\'s space: "Pull 2" in the Changes head after the branch and its base; the bar says no Compare and no Pull',
      [head()[2], head()[3], words(pull().querySelector('.cv-pull-n')), barSays()], [true, true, '2', [false, false, false]]);
    await CB.ws.setStack('G2');
    await until(() => S.pid === 'acme-12-stack-g2' && !pullOn(), 8000, 'the group shows, no Pull');
    await until(() => words(q('#viewChanges .cvp-base')) !== '', 5000, 'the group\'s head has its base');
    check('a group of its stack: Pull applies to the space, not the group; no Pull in the head, the name taking its room; the bar says no Compare and no Pull, and nothing is cut off',
      [CB.pullMain.applies(SPACE), CB.pullMain.applies(G2), pullOn(), keyFills(), barSays(), cut()], [true, false, false, true, [false, false, false], []]);
    await CB.ws.setStack('');
    await until(() => S.pid === 'acme-12' && pullOn(), 8000, 'back on the space, Pull shows');
    check('back on the space Pull is back after the branch and its base, nothing cut off', [head()[2], head()[3], cut()], [true, true, []]);
  }

  async function review() {
    const { R } = OV;
    await until(() => CB.ws.askKnown && CB.ws.askKnown() && CB.ws.isAsk(R.p7), 8000, 'the review spaces are known');
    await CB.ws.open(R.p7);
    await until(() => S.pid === 'review-proj-7', 8000, 'the review space shows');
    CB.views.show('changes');
    await until(() => !!key() && key().getClientRects().length > 0, 5000, 'its Changes head');
    check('a review space: Pull does not apply, no Pull in the head, the name taking its room; the bar says no Compare and no Pull, and nothing is cut off',
      [CB.pullMain.applies(R.p7), pullOn(), keyFills(), barSays(), cut()], [false, false, true, [false, false, false], []]);
  }

  addEventListener('DOMContentLoaded', async () => {
    try {
      await until(() => READY);
      CB.views.show('changes');
      await until(() => !!key(), 8000, 'the Changes head');
      if (window.STACK) await stack(); else await review();
      check('the page threw no error', window.ERRORS || [], []);
    } catch (err) { OUT.error = String((err && err.stack) || err); } finally {
      OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
      document.getElementById('out').textContent = JSON.stringify(OUT, null, 1);
    }
  });
})();
