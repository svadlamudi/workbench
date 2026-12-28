'use strict';
// hiddendfindcases.js: w127d2, the hidden-buttons sweep, for the Find group (findinfiles.js and
// gitpanel.js), run in hiddend-find.html on overviewstub.js's workspaces with findstub.js's answers of
// GET /api/findinfiles ("retry" finds hits, "nothing" none). Each case is a row of the survey
// (qa/o-chrome/w127-hidden-survey.md, section 3): the tab or button stands in the state that used to
// hide it, off, with why as its tooltip or its status as its label, and a click on it does nothing and
// asks nothing. It writes {cases: [{label, ok, got, want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(20); } return true; }
  const one = s => document.querySelector(s);
  const all = s => [...document.querySelectorAll(s)];
  const off = el => (el ? [el.textContent.trim(), !!el.disabled, el.getAttribute('title') || ''] : ['not drawn']);
  const tab = t => one(`#bottom .btab[data-t="${t}"]`);
  // shown is the Find group's tab on show, the panes not hidden
  const shown = () => [(one('#bottom .btab.active') || { dataset: {} }).dataset.t || '', all('#bottom [data-pane]:not(.hidden)').map(p => p.dataset.pane)];
  const quiet = async el => {
    if (!el) return 'not drawn';
    const asks = FIND_ASKS.length, was = JSON.stringify(shown());
    el.click();
    await sleep(200);
    return FIND_ASKS.length === asks && JSON.stringify(shown()) === was;
  };

  addEventListener('DOMContentLoaded', async () => {
    try {
      await until(() => READY && CB.find && CB.git && !!tab('find'));
      // findinfiles.js:43 the Find tab stands, off, until Find in Files is first opened
      check('findinfiles.js:43 Find not opened yet: its tab stands, off, saying how it comes', [off(tab('find')), tab('find').classList.contains('hidden')],
        [['Find', true, 'Find in files not opened yet (⇧⌘F)'], false]);
      // gitpanel.js:27 Annotate and History stand, off, until first used
      check('gitpanel.js:27 Annotate and History not used yet: their tabs stand, off, saying how they come', [off(tab('annotate')), off(tab('history')), tab('annotate').classList.contains('hidden'), tab('history').classList.contains('hidden')],
        [['Annotate', true, 'Nothing annotated yet: Annotate from the editor'], ['History', true, 'No file history opened yet'], false, false]);

      // findinfiles.js:302 the stepper stands before a search: "No hits", ‹ › off
      CB.find.open({ focus: false });
      await until(() => !one('#bottom').classList.contains('hidden') && !!one('.cb-find').offsetParent, 8000, 'Find open');
      check('findinfiles.js:526 opened, the Find tab is on', [tab('find').disabled, tab('find').hasAttribute('title')], [false, false]);
      check('gitpanel.js:27 with Find open, Annotate and History still stand off', [tab('annotate').disabled, tab('history').disabled], [true, true]);
      check('gitpanel.js:27 a click on the off Annotate tab shows nothing else', await quiet(tab('annotate')), true);
      const step = () => all('.cb-find .fi-step .pa-ib');
      const stepRead = () => [one('.cb-find .fi-pos').textContent, !one('.cb-find .fi-step').hidden, step().map(b => [b.disabled, b.title])];
      const NONE = 'No hits to step through';
      check('findinfiles.js:302 nothing searched: the stepper stands, "No hits", ‹ › off, saying why', stepRead(), ['No hits', true, [[true, NONE], [true, NONE]]]);
      const q = one('.cb-find-q');
      const search = async value => { q.focus(); q.value = value; q.dispatchEvent(new Event('input', { bubbles: true })); await sleep(350); await until(() => !one('.cb-find').hasAttribute('data-busy') && !one('.cb-find-list .pa-sks'), 8000, `the search for ${value}`); };
      await search('nothing');
      check('findinfiles.js:302 a search with no hits: "No hits", ‹ › off', stepRead(), ['No hits', true, [[true, NONE], [true, NONE]]]);
      check('findinfiles.js:302 a click on the off › steps nowhere and asks nothing', await quiet(step()[1]), true);
      await search('retry');
      await until(() => /of/.test(one('.cb-find .fi-pos').textContent), 4000, 'the stepper counting');
      check('findinfiles.js:302 with hits: the count, › on with its tip', [/of/.test(one('.cb-find .fi-pos').textContent), step()[1].disabled, step()[1].title], [true, false, 'Next hit (J)']);

      // gitpanel.js:40 Annotate used once: its tab on; History still off
      const infoWas = CB.actions.selectionInfo;
      CB.actions.selectionInfo = () => ({ inProject: true, pid: S.pid, path: 'api/retry.go', a: 1, b: 2, f: null });
      CB.git.annotate({});
      await until(() => !tab('annotate').disabled, 4000, 'Annotate on');
      check('gitpanel.js:40 annotated once: the Annotate tab on, its tooltip gone; History still off', [tab('annotate').disabled, tab('annotate').hasAttribute('title'), off(tab('history'))],
        [false, false, ['History', true, 'No file history opened yet']]);
      const groupW = () => Math.round(one('#bottom').getBoundingClientRect().width);
      check('findinfiles.css: in a head with no room (the group at 360 or less) the off tab gives up its place: fit, not state', [groupW() <= 360, getComputedStyle(tab('history')).display], [true, 'none']);
      CB.dock.move('find', 'right');
      CB.panes.maximize('right', true);
      dispatchEvent(new Event('resize'));
      await until(() => groupW() > 360 && !!tab('history').offsetParent, 4000, 'the group wide');
      check('findinfiles.js:43 another tab on, the group wide: its head shows its tabs, the off one among them', [getComputedStyle(one('#bottom .bhead')).display !== 'none', !!tab('history').offsetParent, tab('history').disabled], [true, true, true]);
      check('gitpanel.js:27 a click on the off History tab shows nothing else', await quiet(tab('history')), true);
      CB.actions.selectionInfo = infoWas;
    } catch (err) { OUT.error = String((err && err.stack) || err); }
    check('the page threw no error', window.ERRORS || [], []);
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    one('#out').textContent = JSON.stringify(OUT);
  });
})();
