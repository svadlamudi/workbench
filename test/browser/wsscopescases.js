'use strict';
// wsscopescases.js: the browser test of the tabs Work, Reviews and All heading the Tree and the Grid,
// run in wsscopes.html (run.mjs). All by default, nothing kept: the work's sections, then a Reviews
// line and a section per author of the review spaces, by name, Unknown author last. Reviews: the
// review spaces alone, kept for the next page; their sections fold, filter and offer Close All, and
// their rows do not drag, nor do work rows drop on them. Work: every workspace but the review
// spaces. The Grid shares the tab picked and sections the review spaces the same way. Ctrl+Alt+[ ]
// (CB.wsTree.order, CB.overview.order) and Alt+Tab (CB.ws.recent) follow the tab. It writes
// {cases: [{label, ok, got, want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  // views draw once a frame (CB.draws, perf r33); a look right after an action comes after its frame
  const settleDraws = () => { if (window.CB && CB.draws) CB.draws.flush(); };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(50); } return true; }
  const $1 = s => document.querySelector(s);
  const $all = s => [...document.querySelectorAll(s)];
  const shown = el => !!el && !el.classList.contains('hidden') && getComputedStyle(el).display !== 'none';
  const base = p => p.split('/').pop();
  const chips = () => $all('#wsnav .wn-chip:not(:disabled)').map(b => `${b.textContent}${b.getAttribute('aria-pressed') === 'true' ? ' ✓' : ''}`);
  const tabs = root => $all(`${root} .ws-scope`).map(b => `${b.textContent}${b.getAttribute('aria-selected') === 'true' ? ' ✓' : ''}`);
  const tree = () => $all('#wsnav .wn-body > *').map(n => (n.classList.contains('wn-divider') ? `— ${n.textContent}` : n.classList.contains('wn-sec')
    ? [n.querySelector('.wn-sname').textContent, n.querySelector('.wn-shead').classList.contains('shut'), [...n.querySelectorAll('.wn-row .wn-name')].map(k => k.textContent)] : n.className));
  const grid = () => $all('#overview .ov-body > *').map(n => (n.classList.contains('ov-divider') ? `— ${n.textContent}` : n.classList.contains('ov-sec')
    ? [n.querySelector('.ov-sname, .ov-skey').textContent, [...n.querySelectorAll('.ov-key')].map(k => k.textContent)] : [...n.querySelectorAll('.ov-key')].map(k => k.textContent)));
  const row = path => $1(`#wsnav .wn-row[data-path="${path}"]`);
  const menuRows = () => $all('#menu:not(.hidden) .mi').map(m => m.textContent);
  const dragTo = (from, to) => {
    const dt = new DataTransfer();
    from.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
    const over = new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt });
    to.dispatchEvent(over);
    to.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
    from.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: dt }));
    return over.defaultPrevented;
  };

  addEventListener('DOMContentLoaded', async () => {
    try {
      const { P, R } = OV;
      localStorage.setItem('cb.ws.gridView', JSON.stringify('cards')); // the cases test the Grid's cards; the map is the default
      // and until reviewflow has read the three review spaces: before, each is Idle (Reading the review…),
      // after, Watching their authors, under Blocked
      const reviewRead = p => { const it = CB.inventory.get(p); return !!it && !!it.review && it.review.loaded !== false; };
      const ready = await until(() => READY && CB.ws.dashData() && CB.ws.askKnown() && $all('#wsnav .wn-sec.author').length === 3 && [R.p7, R.p9, R.a3].every(reviewRead));
      check('the page is ready, its three review spaces read', [ready, [R.p7, R.p9, R.a3].map(reviewRead)], [true, [true, true, true]]);

      // ---- All, by default
      // under All the chips say Home's numbers (homeutil.placesOf, N-15): the review spaces, watching
      // their authors and asking nothing, are under Reviews alone, as Home counts none of them
      check('All by default, nothing kept: one row of chips, Reviews among them, none pressed (G-28)', [CB.ws.nav(), CB.ws.scope(), localStorage.getItem('cb.ws.scope'), chips()],
        ['tree', 'all', null, ['You3', 'Working1', 'Reviews3']]);
      settleDraws();
      check('the Tree\'s chips are the Map\'s, a chip a place; they, the Parked and Quiet folds and Reviews add up to its All tab (7)',
        [$all('#wsnav .wn-chip').reduce((n, c) => n + +c.querySelector('span').textContent, 0)
          + $all('#wsnav .wn-sec.parked:not(.hidden-sec) .wn-sname').reduce((n, s) => n + +s.textContent.split(' ').pop(), 0),
        +$1('#wsnav .wn-scopes .ws-scope[data-scope="all"] .ws-scount').textContent, $all('#wsnav .wn-chip').every(c => c.dataset.chip === 'reviews' || overviewutil.MAP_CHIPS.some(x => x.id === c.dataset.chip))], [7, 7, true]);
      check('All: the work\'s sections, then a Reviews line and a section per author by name, Unknown author last', tree(), [
        ['Ungrouped', false, ['ACME-12', 'web', 'ACME-14', 'nt-tidy-docs']], '— Reviews',
        ['Ana Lee', false, ['review-proj-7']], ['bo-dev', false, ['review-proj-9']], ['Unknown author', false, ['review-abc-3']]]);
      const ana = $1('#wsnav .wn-shead[data-sec="a:ana-dev"]');
      check('an author\'s head: their name, their login beside it, how many', [ana.querySelector('.wn-skey').textContent, ana.querySelector('.wn-scount').textContent, ana.getAttribute('draggable')],
        ['ana-dev', '1', null]);
      check('Ctrl+Alt+[ ] go through the work, then the review spaces', CB.wsTree.order().map(base), ['ACME-12', 'web', 'ACME-14', 'nt-tidy-docs', 'review-proj-7', 'review-proj-9', 'review-abc-3']);
      check('a review space\'s row does not drag', [row(R.p7).getAttribute('draggable'), row(P.web).getAttribute('draggable')], ['false', 'true']);
      const made = CB.ws.groups.edit(null, [P.a12]);
      await until(() => $1('.ws-gdialog'));
      $1('.ws-gdialog .ok').click();
      const gid = await made;
      check('a work row dropped on an author\'s section goes nowhere', [dragTo(row(P.web), $1('#wsnav .wn-sec[data-sec="a:bo-dev"] .wn-shead')), CB.ws.groups.list().find(g => g.id === gid).paths.map(base)], [false, ['ACME-12']]);
      CB.ws.groups.remove(gid);

      // ---- Reviews
      $1('#wsnav .wn-chip[data-chip="reviews"]').click();
      await until(() => CB.ws.scope() === 'reviews');
      check('the Reviews chip: the review spaces alone, by author, kept for the next page; no New group', [tree(), chips(), localStorage.getItem('cb.ws.scope'), shown($1('#wsnav .wn-head [data-act="new-group"]'))],
        [[['Ana Lee', false, ['review-proj-7']], ['bo-dev', false, ['review-proj-9']], ['Unknown author', false, ['review-abc-3']]], ['Blocked3', 'Reviews3 ✓'], '"reviews"', false]);
      check('Ctrl+Alt+[ ] go through the review spaces alone', CB.wsTree.order().map(base), ['review-proj-7', 'review-proj-9', 'review-abc-3']);
      $1('#wsnav .wn-shead[data-sec="a:bo-dev"]').click();
      settleDraws();
      check('an author\'s section folds, kept beside the other folds', [tree()[1], JSON.parse(localStorage.getItem('cb.ws.treeShut'))], [['bo-dev', true, []], ['a:bo-dev']]);
      $1('#wsnav .wn-shead[data-sec="a:bo-dev"]').click();
      const filter = $1('#wsnav .wn-filter');
      filter.value = 'lee'; filter.dispatchEvent(new Event('input'));
      check('the filter finds a review space by its author\'s name', tree(), [['Ana Lee', false, ['review-proj-7']]]);
      filter.value = 'acme-12'; filter.dispatchEvent(new Event('input'));
      settleDraws();
      check('the filter keeps to the tab', [tree(), $1('#wsnav .wn-empty').textContent], [['wn-empty'], 'No workspace matches']);
      filter.value = ''; filter.dispatchEvent(new Event('input'));
      $1('#wsnav .wn-shead[data-sec="a:bo-dev"] .wn-smore').click();
      check('an author\'s menu closes their review spaces', menuRows(), ['Close all']);
      hideMenu();

      // ---- Work
      CB.ws.open(P.a12);
      await until(() => S.pid === 'acme-12');
      CB.ws.setScope('work'); // the map's Work tab; the Tree has the Reviews chip alone
      await until(() => CB.ws.scope() === 'work');
      check('Work is the map\'s tab: the Tree reads it as All and hides nothing, the Reviews chip not pressed', [tree(), chips()],
        [[['Ungrouped', false, ['ACME-12', 'web', 'ACME-14', 'nt-tidy-docs']], '— Reviews', ['Ana Lee', false, ['review-proj-7']], ['bo-dev', false, ['review-proj-9']], ['Unknown author', false, ['review-abc-3']]], ['You3', 'Working1', 'Reviews3']]);
      check('Ctrl+Alt+[ ] go through the rows the Tree shows', CB.wsTree.order().map(base), ['ACME-12', 'web', 'ACME-14', 'nt-tidy-docs', 'review-proj-7', 'review-proj-9', 'review-abc-3']);
      check('Alt+Tab goes through what the Tree shows, review spaces too', [CB.ws.recent().length, CB.ws.recent().map(base).filter(n => /^review-/.test(n)).length], [8, 3]);
      CB.ws.open(R.p9);
      await until(() => S.pid === 'review-proj-9');
      check('a review space shown under Work stays Alt+Tab\'s first', CB.ws.recent().map(base).slice(0, 2), ['review-proj-9', 'ACME-12']);
      CB.ws.setScope('all');
      check('All: Alt+Tab goes through every workspace', CB.ws.recent().length, 8);

      // ---- the Grid shares the tab
      CB.ws.setScope('reviews');
      CB.ws.setNav('grid');
      CB.overview.show();
      await until(() => $all('#overview .ov-card').length === 3);
      check('the Grid has the tab picked in the Tree', tabs('#overview'), ['Work4', 'Reviews3 ✓', 'All7']);
      check('the Tree\'s tabs are the Map\'s: Work, Reviews and All read the same three numbers (M2)', $all('#wsnav .wn-scopes .ws-scope .ws-scount').map(n => n.textContent), $all('#overview .ws-scope .ws-scount').map(n => n.textContent));
      check('the Grid\'s Reviews: a section per author', grid(), [['Ana Lee', ['review-proj-7']], ['bo-dev', ['review-proj-9']], ['Unknown author', ['review-abc-3']]]);
      check('the status chips count the tab\'s', $all('#overview .ov-chip > span').reduce((n, s) => n + +s.textContent, 0), 3);
      check('the Grid\'s order follows the tab', CB.overview.order().map(base), ['review-proj-7', 'review-proj-9', 'review-abc-3']);
      $1('#overview .ws-scope[data-scope="all"]').click();
      await until(() => $all('#overview .ov-card').length === 7);
      check('the Grid\'s All: the work, then a Reviews line and the authors', [grid(), CB.ws.scope(), localStorage.getItem('cb.ws.scope')],
        [[['ACME-12', 'web', 'ACME-14', 'nt-tidy-docs'], '— Reviews', ['Ana Lee', ['review-proj-7']], ['bo-dev', ['review-proj-9']], ['Unknown author', ['review-abc-3']]], 'all', '"all"']);
      check('its order: the work, then the review spaces', CB.overview.order().map(base), ['ACME-12', 'web', 'ACME-14', 'nt-tidy-docs', 'review-proj-7', 'review-proj-9', 'review-abc-3']);
      $1('#overview .ws-scope[data-scope="work"]').click();
      await until(() => $all('#overview .ov-card').length === 4);
      check('the Grid\'s Work: one grid of the work, as before', grid(), [['ACME-12', 'web', 'ACME-14', 'nt-tidy-docs']]);
      CB.overview.hide();
      CB.ws.setScope('all');
      check('the page threw no error', ERRORS, []);
    } catch (err) { OUT.error = String((err && err.stack) || err); }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT, null, 1);
  });
})();
