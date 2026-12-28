'use strict';
// hiddendchipscases.js: w127d2, the hidden-buttons sweep, for the who-acts filter chips
// (overviewutil.treeChips, drawn at wstree.js:205 and overview.js:283), run in hiddend-chips.html on
// nav.html's world (overviewstub.js and navstub.js: four workspaces, ACME-14 parked, no review space).
// Each case is a row of the survey (qa/o-chrome/w127-hidden-survey.md, section 3): a chip with no
// workspace under it stands at 0, off, with why as its tooltip, and a click on it filters nothing. It
// writes {cases: [{label, ok, got, want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const frame = () => { if (window.CB && CB.draws) CB.draws.flush(); };
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while ((frame(), !fn())) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timeout', 'ok'); return false; } await sleep(30); } return true; }
  const $1 = s => document.querySelector(s);
  const $all = s => [...document.querySelectorAll(s)];
  const name = p => p.split('/').pop();
  // chip is how a chip stands: its label, off or not, its tooltip; 'not drawn' for none
  const chip = el => (el ? [el.textContent, !!el.disabled, el.getAttribute('title') || ''] : ['not drawn']);
  const treeChip = id => $1(`#wsnav .wn-chip[data-chip="${id}"]`);
  const mapChip = id => $1(`#overview .ov-chip[data-filter="${id}"]`);
  const OFF = {
    stopped: ['Stopped0', true, 'No workspace is stopped right now'],
    blocked: ['Blocked0', true, 'No workspace is blocked right now'],
    idle: ['Idle0', true, 'No workspace is idle right now'],
    done: ['Done0', true, 'No workspace is done right now'],
    quiet: ['Quiet0', true, 'No workspace is quiet right now'],
  };
  // quiet clicks el and says whether nothing changed: the chip kept, the rows or cards the same
  const quiet = async (el, kept, shown) => {
    if (!el) return 'not drawn';
    const was = [kept(), shown()];
    el.click();
    frame();
    await sleep(150);
    frame();
    return JSON.stringify([kept(), shown()]) === JSON.stringify(was);
  };

  addEventListener('DOMContentLoaded', async () => {
    try {
      await until(() => READY && CB.ws.dashData() && S.pid === 'acme-12' && CB.inventory.all().length >= 4);
      await until(() => !!$1('#wsnav.folded .rail'));
      $1('#wsnav.folded .rail [data-rail="unfold"]').click();
      await until(() => !$1('#wsnav').classList.contains('folded') && $all('#wsnav .wn-row').length >= 3);
      const rows = () => $all('#wsnav .wn-row:not(.mo-ghost)').map(r => name(r.dataset.path));

      // overviewutil.js:43 the Tree's chips: every bucket stands, the ones with none at 0, off
      check('overviewutil.js:43 (wstree.js:205) the Tree draws a chip a bucket, then Reviews, whatever their counts',
        $all('#wsnav .wn-chip').map(c => c.dataset.chip), ['you', 'stopped', 'agents', 'blocked', 'idle', 'done', 'parked', 'quiet', 'reviews']);
      check('overviewutil.js:43 (wstree.js:205) a Tree chip with no workspace stands at 0, off, saying none is in it',
        Object.keys(OFF).map(id => chip(treeChip(id))), Object.values(OFF));
      check('overviewutil.js:43 (wstree.js:205) the chips with workspaces stay on', ['you', 'agents', 'parked'].map(id => { const c = treeChip(id); return c ? [!c.disabled, +c.querySelector('span').textContent > 0] : 'not drawn'; }),
        [[true, true], [true, true], [true, true]]);
      // overviewutil.js:44 Reviews at none, in a world with no review space
      check('overviewutil.js:44 (wstree.js:205) the Reviews chip with no review space stands at 0, off, saying so', chip(treeChip('reviews')), ['Reviews0', true, 'No review spaces']);
      check('overviewutil.js:43 a click on the Stopped chip at none filters nothing', await quiet(treeChip('stopped'), () => CB.wsTree.chip(), rows), true);
      check('overviewutil.js:44 a click on the Reviews chip at none filters nothing', await quiet(treeChip('reviews'), () => CB.wsTree.chip(), rows), true);

      // fit: where the Tree's nav is narrow the chips at none give way (overview.css, container wn-chips)
      const seen = sel => $all(sel).filter(c => c.getClientRects().length).map(c => c.dataset.chip || c.dataset.filter);
      check('fit: in a Tree pane of 372px or less only the chips at none give way, the rest drawn', [Math.round($1('#wsnav .wn-pane').getBoundingClientRect().width) <= 372, seen('#wsnav .wn-chip'), $all('#wsnav .wn-chip').length],
        [true, ['you', 'agents', 'parked'], 9]);
      { const nav = $1('#wsnav'), was = nav.style.width;
        nav.style.width = '480px';
        frame();
        check('fit: in a Tree pane with room every chip is drawn, the ones at none off', [Math.round($1('#wsnav .wn-pane').getBoundingClientRect().width) > 372, seen('#wsnav .wn-chip')],
          [true, ['you', 'stopped', 'agents', 'blocked', 'idle', 'done', 'parked', 'quiet', 'reviews']]);
        nav.style.width = was;
        frame(); }
      // a busy chip keeps its box (CB.busy): one at none the fit drops stays where it is while busy
      { const c = treeChip('stopped');
        if (c) { c.classList.add('is-busy'); c.setAttribute('aria-busy', 'true'); }
        check('fit: a busy chip keeps its box, even one at none the fit would drop', seen('#wsnav .wn-chip'), ['you', 'stopped', 'agents', 'parked']);
        if (c) { c.classList.remove('is-busy'); c.removeAttribute('aria-busy'); } }

      // overviewutil.js:43 the map's chips (overview.js:283): the same, without Reviews
      CB.ws.setNav('grid');
      CB.overview.show();
      await until(() => $all('#overview .mv-tile').length >= 3);
      const tiles = () => $all('#overview .mv-tile').map(t => t.dataset.path || t.textContent).sort();
      const picked = () => $all('#overview .ov-chip.on').map(c => c.dataset.filter);
      check('overviewutil.js:43 (overview.js:283) the map draws a chip a bucket, whatever their counts, no Reviews',
        $all('#overview .ov-chip').map(c => c.dataset.filter), ['you', 'stopped', 'agents', 'blocked', 'idle', 'done', 'parked', 'quiet']);
      check('overviewutil.js:43 (overview.js:283) a map chip with no workspace stands at 0, off, saying none is in it',
        Object.keys(OFF).map(id => chip(mapChip(id))), Object.values(OFF));
      check('overviewutil.js:43 (overview.js:283) a click on the Quiet chip at none filters nothing', await quiet(mapChip('quiet'), picked, tiles), true);
      // fit (overview.js placeChips): at 1280 the head stays one line, the chips at none giving way first
      { const head = $1('#overview .ov-head'), row = $1('#overview .ov-chips'), sheet = $1('#overview .ov-sheet');
        const line = () => { const t = [...head.children].filter(c => c.getClientRects().length && !c.classList.contains('ov-spacer')).map(c => { const r = c.getBoundingClientRect(); return r.top + r.height / 2; }); return Math.max(...t) - Math.min(...t) < 4; };
        CB.overview.layoutHead();
        check('fit: at 1280 the head is one line, only the chips at none gone from it', [line(), head.classList.contains('chips-below'), row.classList.contains('fit'), seen('#overview .ov-chip'), $all('#overview .ov-chip').length],
          [true, false, true, ['you', 'agents', 'parked'], 8]);
        const was = sheet.style.cssText;
        sheet.style.cssText += ';flex: none; width: 2486px; max-width: none';
        CB.overview.layoutHead();
        check('fit: at 2560 all eight chips are drawn, on the head\'s one line', [line(), head.classList.contains('chips-below'), row.classList.contains('fit'), seen('#overview .ov-chip')],
          [true, false, false, ['you', 'stopped', 'agents', 'blocked', 'idle', 'done', 'parked', 'quiet']]);
        sheet.style.cssText = was;
        CB.overview.layoutHead(); }
      check('the page threw no error', (window.ERRORS || []).slice(), []);
    } catch (err) {
      OUT.error = String((err && err.stack) || err);
    }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    $1('#out').textContent = JSON.stringify(OUT);
  });
})();
