'use strict';
// overflowscases.js: the browser test of wbutil.overflows (W120), run in overflows.html. A row's words
// a fraction of a pixel past its content box (0.4px: what left "Deci…" in the header's chip, w119b)
// are cut, where scrollWidth > clientWidth + 1, whole pixels, reads them whole; with room to spare
// they are not. Its padding and borders are out of its room; a flex row of cells past its own box is
// cut as a row of words is; a row not drawn, or empty, is not. It writes {cases: [{label, ok, got,
// want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const rows = document.getElementById('rows');
  const add = html => { rows.insertAdjacentHTML('beforeend', html); return rows.lastElementChild; };
  // words is the width of e's contents as laid out
  const words = e => { const r = document.createRange(); r.selectNodeContents(e); return r.getBoundingClientRect().width; };
  // short sets e's content box to its words' width less by px (a negative px: room to spare)
  const short = (e, by) => { e.style.width = 'auto'; e.style.width = `${(words(e) - by).toFixed(3)}px`; return e; };
  const rounded = e => e.scrollWidth > e.clientWidth + 1;
  try {
    const TEXT = 'Decide on the plan';
    for (const cls of ['w', 'w clip', 'w pad']) {
      const e = add(`<span class="${cls}">${TEXT}</span>`);
      short(e, 0.4);
      check(`"${cls}" 0.4px short of its words: cut, where the rounded test reads it whole`, [wbutil.overflows(e), rounded(e)], [true, false]);
      short(e, 2);
      check(`"${cls}" 2px short: cut, as the rounded test reads it`, [wbutil.overflows(e), rounded(e)], [true, true]);
      short(e, -1);
      check(`"${cls}" with 1px to spare: whole`, wbutil.overflows(e), false);
      e.style.width = '';
      e.style.display = 'inline-block';
      check(`"${cls}" as wide as its words (its own width): whole`, wbutil.overflows(e), false);
    }
    // a row of cells, 37.3 + 41.1 + 20px wide, in a box 0.4px short of them, and with room
    const row = add('<div class="row"><span style="width:37.3px">a</span><span style="width:41.1px">b</span><span style="width:20px">c</span></div>');
    row.style.width = `${(37.3 + 41.1 + 20 - 0.4).toFixed(3)}px`;
    check('a row of cells 0.4px past its box: cut, where the rounded test reads it whole', [wbutil.overflows(row), rounded(row)], [true, false]);
    row.style.width = `${(37.3 + 41.1 + 20 + 0.5).toFixed(3)}px`;
    check('a row of cells with room to spare: whole', wbutil.overflows(row), false);
    // a row of crumbs (the status bar's: each its ellipsis): one cut by its own box is a cut crumb, not
    // a cut row; the row, 0.4px short of its cells, is cut
    const crumbs = add('<div class="row"><span class="w" style="flex:0 1 auto;min-width:0;width:auto">a/long/path/to/a/file/in/the/tree.go</span><span style="width:30px">x</span></div>');
    crumbs.style.width = '120px';
    check('a row whose crumb is cut by its own box: the crumb cut, the row not', [wbutil.overflows(crumbs.firstElementChild), wbutil.overflows(crumbs)], [true, false]);
    crumbs.firstElementChild.style.flex = 'none';
    crumbs.firstElementChild.style.width = `${(120 - 30 + 0.4).toFixed(3)}px`;
    check('the same row, its crumb a fixed 0.4px too wide: the row cut', [wbutil.overflows(crumbs), rounded(crumbs)], [true, false]);
    const hidden = add(`<span class="w hide">${TEXT}</span>`);
    check('a row not drawn: not cut', wbutil.overflows(hidden), false);
    const empty = add('<span class="w pad" style="width:0"></span>');
    check('an empty row with no room: not cut', wbutil.overflows(empty), false);
    OUT.error = null;
  } catch (err) {
    OUT.error = String((err && err.stack) || err);
  }
  OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
  document.getElementById('out').textContent = JSON.stringify(OUT);
})();
