'use strict';
// narrowpanescases.js: the left slot's head at its least width and the empty editor's list in a narrow
// pane (o-panes2's W118 finds), run in narrowpanes.html, at the page's width and again in 412px and
// 380px frames (narrow.js).
// The left slot at its least width (160): on each of its views (Project, Changes, Find) every control
// of its head, the view's own row and the slot's buttons over it, lies inside the slot and under
// nothing (the one at its centre is itself; the slot's buttons are see-through at rest, never absent).
// The empty editor's list (the palette's keys): at any width of its pane, each of its words lies whole
// inside the pane, or the list is not shown; never a word cut by the pane's edge. It writes
// {cases: [{label, ok, got, want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(25); } return true; }
  const part = async fn => { try { await fn(); } catch (err) { check(`no error: ${String(err).slice(0, 160)}`, String((err && err.stack) || err).slice(0, 600), ''); } };
  const $1 = s => document.querySelector(s);
  const settle = () => sleep(500); // the panes' push (--pane-dur) over
  const boxOf = el => el.getBoundingClientRect();
  const nameOf = e => String(e.getAttribute('aria-label') || e.title || e.textContent || e.className).trim().replace(/\s+/g, ' ').slice(0, 30);
  const shown = e => e.getClientRects().length && boxOf(e).width > 4 && boxOf(e).height > 4 && getComputedStyle(e).visibility !== 'hidden';
  // heads: the controls of the left slot's head row, its view's own and the slot's, as drawn
  const headControls = () => {
    const side = $1('#sidebar'), top = boxOf(side).top;
    return [...side.querySelectorAll('button, [role="button"], input')].filter(e => shown(e) && boxOf(e).top < top + 80 && !e.closest('#tree, .blist, .cv-list, .cv-body'));
  };
  // covered: those whose centre shows something else, or that lie outside the slot
  const covered = () => { const s = boxOf($1('#sidebar')); return headControls().flatMap(e => {
    const r = boxOf(e);
    if (r.left < s.left - 0.5 || r.right > s.right + 0.5) return [`${nameOf(e)}: outside the slot`];
    const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return top && e.contains(top) ? [] : [`${nameOf(e)}: under ${top ? (top.title || top.getAttribute('aria-label') || top.id || String(top.className && top.className.baseVal != null ? top.className.baseVal : top.className).split(' ')[0] || top.tagName) : 'nothing'}`];
  }); };
  // cutWords: the empty list's words not wholly inside the pane (its host's box), per text node; [] when
  // the list is not shown
  const cutWords = empty => {
    const inner = empty.querySelector('.eg-empty-inner'), host = boxOf(empty);
    if (!inner || !inner.checkVisibility()) return [];
    const out = [], walk = document.createTreeWalker(inner, NodeFilter.SHOW_TEXT);
    for (let t = walk.nextNode(); t; t = walk.nextNode()) {
      for (const m of t.data.matchAll(/\S+/g)) {
        const r = document.createRange(); r.setStart(t, m.index); r.setEnd(t, m.index + m[0].length);
        const rects = [...r.getClientRects()];
        if (rects.length !== 1 || rects.some(b => b.left < host.left - 0.5 || b.right > host.right + 0.5 || b.top < host.top - 0.5 || b.bottom > host.bottom + 0.5)) out.push(m[0]);
      }
    }
    return out;
  };

  addEventListener('DOMContentLoaded', async () => {
    try {
      const W = window.NARROW || innerWidth;
      await until(() => READY && CB.ws.dashData() && S.pid === 'acme-12', 20000, 'the app ready on ACME-12');
      await settle();
      await part(async () => {
        if (window.NARROW) { CB.panes.show('project', 'api'); await settle(); }
        await until(() => !$1('#app').classList.contains('fold-left') && $1('#sidebar').checkVisibility(), 5000, 'the left slot shown');
        check(`at ${W}: the left slot at its least width`, Math.round(boxOf($1('#sidebar')).width), 160);
        const views = [['Project', '#toolstrip .vs-btn[data-view="project"]'], ['Changes', '#toolstrip .vs-btn[data-view="changes"]'], ['Find', '#toolstrip .vs-btn[data-lpane="find"]']];
        for (const [name, sel] of views) {
          const b = $1(sel);
          if (!b) { check(`at ${W}: the ${name} view's strip button`, false, true); continue; }
          if (!b.classList.contains('active')) { b.click(); await settle(); }
          await settle();
          check(`at ${W}: the left slot at 160 on ${name}: its head's controls (${headControls().length}) inside it and under nothing`, [headControls().length > 2, covered()], [true, []]);
        }
        $1('#toolstrip .vs-btn[data-view="project"]').click();
        await settle();
        // the project's name at 160: whole, cut where a word ends, or gone, never cut inside a word; the
        // button's name and tooltip keep the whole of it
        // (WORDCUT.mid leaves a first word wider than its box to CSS: the name's state is read too, as
        // gone, whole, or a wordclip cut, which lands where a word ends)
        const nameEl = $1('#projBtnName'), btn = $1('#projBtn'), full = nameEl.textContent;
        const nameState = () => !nameEl.checkVisibility() ? 'gone' : nameEl.dataset.wclip === 'cut' ? 'cut at a word' : nameEl.scrollWidth <= nameEl.clientWidth + 1 ? 'whole' : 'cut by CSS';
        check(`at ${W}: the left slot at 160: the project's name (${full}) whole, cut where a word ends or gone, never cut inside a word; the button's name and tooltip keep it`,
          [['whole', 'cut at a word', 'gone'].includes(nameState()) || nameState(), WORDCUT.mid(btn), (btn.getAttribute('aria-label') || '').includes(full), (btn.title || '').includes(full)], [true, [], true, true]);
        if (!window.NARROW) {
          // the slot dragged wider (its width as the split's drag sets it): the name shows whole again
          const side = $1('#sidebar'), was = side.style.width;
          side.style.width = '340px';
          await settle();
          check('the left slot at 340: the project\'s name whole, the actions on its row', [nameEl.checkVisibility(), nameEl.dataset.wclip || '', nameEl.scrollWidth <= nameEl.clientWidth + 1, $1('#viewProject > .panel-head').classList.contains('ph-two')], [true, '', true, false]);
          side.style.width = was;
          await settle();
        }
      });
      await part(async () => {
        const empty = [...document.querySelectorAll('.eg-empty')].find(e => e.checkVisibility());
        if (!empty) { check(`at ${W}: the empty editor's list shown`, false, true); return; }
        check(`at ${W}: the empty editor's list as the window leaves it: no word cut by the pane's edge`, cutWords(empty), []);
        if (!window.NARROW) {
          // the pane narrowed from 600 to 40 (its box set as a narrower pane's would be): at each width
          // every word whole inside it, or the list not shown; wide, it shows
          const host = boxOf(empty.parentElement), cut = [], hidden = [];
          for (let w = 600; w >= 40; w -= 4) {
            empty.style.right = Math.max(0, host.width - w) + 'px';
            const words = cutWords(empty);
            if (words.length) cut.push(`${w}: ${words.slice(0, 3).join(' ')}`);
            if (!empty.querySelector('.eg-empty-inner').checkVisibility()) hidden.push(w);
          }
          empty.style.right = '';
          check('the empty editor\'s pane from 600 to 40 wide: never a word cut by its edge', cut.slice(0, 6), []);
          check('the empty editor\'s list shows at 600, 280, 200 and 132 wide (412\'s editor beside the Tree), and not at 60', [600, 280, 200, 132, 60].map(w => !hidden.includes(w)), [true, true, true, true, false]);
        }
      });
      check('no uncaught errors', window.ERRORS || [], []);
    } catch (e) { OUT.error = String(e && e.stack || e); }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT);
  });
})();
