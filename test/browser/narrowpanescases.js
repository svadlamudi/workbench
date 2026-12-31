'use strict';
// narrowpanescases.js: the left slot's head at its least width and the empty editor's list in a narrow
// pane (o-panes2's W118 finds), run in narrowpanes.html, at the page's width and again in 412px and
// 380px frames (narrow.js).
// The left slot at its least width (160): on each of its views (Project, Changes, Find) every control
// of its head, the view's own row and the slot's buttons over it, lies inside the slot and under
// nothing (the one at its centre is itself; the slot's buttons are see-through at rest, never absent).
// The empty editor's list (the palette's keys): at any width of its pane, each of its words lies whole
// inside the pane, or the list is not shown; never a word cut by the pane's edge.
// The side slots' folds (w124a, w125a) in a 570px window, and the drawer the sidebar is in the 412px and
// 380px frames (w134f) asked for and shut the same ways. It writes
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
      if (!NARROWGUARD.AS) await part(async () => {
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
      if (!NARROWGUARD.AS) await part(async () => {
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
      // w124a: a side slot folded in a window too narrow for both (the left kept), its pane changed by
      // panes.show or by its strip button: the asked pane shows, the slot unfolded (the left folding),
      // where it stayed folded, #rpanel display: none while the slot said it showed the pane
      const w124a = W => part(async () => {
        const rp = $1('#rpanel'), app = $1('#app');
        const state = () => ({ active: CB.panes.active('right'), visible: CB.panes.visible('right'), drawn: rp.checkVisibility(), foldRight: app.classList.contains('fold-right'), foldLeft: app.classList.contains('fold-left'),
          body: (() => { const b = rp.querySelector(`:scope > [data-rp-pane="${CB.panes.active('right')}"]`); return !!b && b.checkVisibility(); })() });
        const strip = () => [...document.querySelectorAll('#rstrip [data-rtool]')].filter(b => !b.classList.contains('hidden') && !b.disabled).map(b => b.dataset.rtool);
        const foldRight = async first => {
          CB.panes.show(first, 'api'); await settle();
          CB.panes.show('project', 'api'); await settle();
          return state();
        };
        const tools = strip(), [a, b] = tools;
        const pre = await foldRight(a);
        check(`at ${W}: the right slot on ${a}, folded behind the left (the precondition)`, [pre.active, pre.visible, pre.drawn, pre.foldRight], [a, true, false, true]);
        CB.panes.show(b, 'api'); await settle();
        check(`at ${W}: folded, panes.show('${b}'): ${b} shows, the right slot unfolded and drawn, the left folded`, state(), { active: b, visible: true, drawn: true, foldRight: false, foldLeft: true, body: true });
        const pre2 = await foldRight(a);
        check(`at ${W}: again on ${a}, folded`, [pre2.active, pre2.foldRight], [a, true]);
        $1(`#rstrip [data-rtool="${b}"]`).click(); await settle();
        check(`at ${W}: folded, ${b}'s strip button pressed: ${b} shows, the right slot unfolded and drawn, the left folded`, state(), { active: b, visible: true, drawn: true, foldRight: false, foldLeft: true, body: true });
        // the same on the left: the left slot on Project folded behind the right, its view changed
        const side = $1('#sidebar'), view = () => (CB.views && CB.views.current ? CB.views.current() : '');
        const left = () => ({ view: view(), drawn: side.checkVisibility(), foldLeft: app.classList.contains('fold-left'), foldRight: app.classList.contains('fold-right'), body: !!$1('#viewChanges') && $1('#viewChanges').checkVisibility() });
        const foldLeft = async () => { CB.panes.show('project', 'api'); await settle(); CB.panes.show(a, 'api'); await settle(); return left(); };
        const pre3 = await foldLeft();
        check(`at ${W}: the left slot on Project, folded behind the right (the precondition)`, [pre3.view, pre3.drawn, pre3.foldLeft], ['project', false, true]);
        CB.panes.show('changes', 'api'); await settle();
        check(`at ${W}: folded, panes.show('changes'): Changes shows, the left slot unfolded and drawn, the right folded`, left(), { view: 'changes', drawn: true, foldLeft: false, foldRight: true, body: true });
        await foldLeft();
        $1('#toolstrip .vs-btn[data-view="changes"]').click(); await settle();
        check(`at ${W}: folded, the Changes strip button pressed: Changes shows, the left slot unfolded and drawn, the right folded`, left(), { view: 'changes', drawn: true, foldLeft: false, foldRight: true, body: true });
        // the palette's Show Changes and a notice's Open ask through CB.views.show, not the strip
        await foldLeft();
        CB.views.show('changes', { focus: true }); await settle();
        check(`at ${W}: folded, CB.views.show('changes') (the palette's Show Changes): Changes shows, the left slot unfolded and drawn, the right folded`, left(), { view: 'changes', drawn: true, foldLeft: false, foldRight: true, body: true });
      });
      // w125a: (a) asking again for the view a folded sidebar shows already (the palette's Show Changes,
      // Alt+0) takes the room, where it stayed folded; Find closing over it is no ask and leaves it
      // folded. (b) each workspace's fold comes back as it was left: ACME-12 left with the sidebar kept
      // (the right folded) came back with the right kept, the sidebar folded
      const w125a = W => part(async () => {
        const app = $1('#app'), side = $1('#sidebar'), rp = $1('#rpanel');
        const tools = () => [...document.querySelectorAll('#rstrip [data-rtool]')].filter(b => !b.classList.contains('hidden') && !b.disabled).map(b => b.dataset.rtool);
        const a = tools()[0];
        const left = () => ({ view: CB.views.current(), drawn: side.checkVisibility(), foldLeft: app.classList.contains('fold-left'), foldRight: app.classList.contains('fold-right'), body: !!$1('#viewChanges') && $1('#viewChanges').checkVisibility() });
        const key = (code, mods = {}) => document.body.dispatchEvent(new KeyboardEvent('keydown', { code, key: code.replace(/^Digit/, ''), bubbles: true, cancelable: true, ...mods }));
        const foldChanges = async () => {
          CB.panes.show('changes', 'api'); await settle();
          CB.panes.show(a, 'api'); await settle();
          return { ...left(), focusIn: $1('#viewChanges').contains(document.activeElement) };
        };
        const pre = await foldChanges();
        check(`at ${W}: the left slot on Changes, folded behind the right (the precondition)`, pre, { view: 'changes', drawn: false, foldLeft: true, foldRight: false, body: false, focusIn: false });
        CB.views.show('changes', { focus: true }); await settle();
        check(`at ${W}: folded on Changes, CB.views.show('changes') again (the palette's Show Changes): drawn, the left unfolded, the right folded`, left(), { view: 'changes', drawn: true, foldLeft: false, foldRight: true, body: true });
        const pre2 = await foldChanges();
        check(`at ${W}: again on Changes, folded`, [pre2.view, pre2.foldLeft, pre2.focusIn], ['changes', true, false]);
        key('Digit0', { altKey: true }); await settle();
        check(`at ${W}: folded on Changes, Alt+0: drawn, the left unfolded, the right folded`, left(), { view: 'changes', drawn: true, foldLeft: false, foldRight: true, body: true });
        // Find over Changes, folded behind the right, closed: the view under it comes back, still folded
        CB.panes.show('find', 'api'); await settle();
        CB.panes.show(a, 'api'); await settle();
        const findPre = { find: CB.panes.active('left'), foldLeft: app.classList.contains('fold-left') };
        check(`at ${W}: Find over Changes, folded behind the right (the precondition)`, findPre, { find: 'find', foldLeft: true });
        $1('#bClose').click(); await settle();
        check(`at ${W}: folded, Find closed: Changes under it, the sidebar still folded, the right drawn`, { ...left(), right: CB.panes.active('right'), rightDrawn: rp.checkVisibility() },
          { view: 'changes', drawn: false, foldLeft: true, foldRight: false, body: false, right: a, rightDrawn: true });
        // (b) ACME-12 left with Changes drawn and the right folded; ACME-14 left with the right drawn
        const fold = () => ({ pid: S.pid, foldLeft: app.classList.contains('fold-left'), foldRight: app.classList.contains('fold-right'), leftDrawn: side.checkVisibility(), rightDrawn: rp.checkVisibility(), view: CB.views.current(), right: CB.panes.active('right') });
        const go = async (path, pid) => { CB.ws.open(path); await until(() => S.pid === pid, 10000, `${pid} shows`); await settle(); };
        CB.panes.show('changes', 'api'); await settle();
        const left12 = fold();
        check(`at ${W}: ACME-12 left with Changes drawn, ${a} folded`, left12, { pid: 'acme-12', foldLeft: false, foldRight: true, leftDrawn: true, rightDrawn: false, view: 'changes', right: a });
        await go(OV.P.a14, 'acme-14');
        const b14 = tools()[0];
        check(`at ${W}: ACME-14, left with both shown and no side kept (as if wide), from ACME-12 with the sidebar kept: its pane takes the room, nothing carried over`,
          [fold().foldLeft, fold().foldRight, fold().leftDrawn, fold().rightDrawn, fold().right], [true, false, false, true, 'ticket']);
        CB.panes.show('changes', 'api'); await settle();
        CB.panes.show(b14, 'api'); await settle();
        const left14 = fold();
        check(`at ${W}: ACME-14 left with ${b14} drawn, the sidebar folded`, left14, { pid: 'acme-14', foldLeft: true, foldRight: false, leftDrawn: false, rightDrawn: true, view: 'changes', right: b14 });
        await go(OV.P.a12, 'acme-12');
        check(`at ${W}: back on ACME-12: its fold as it was left, Changes drawn and ${a} folded`, fold(), left12);
        const stored = JSON.parse(localStorage.getItem('cb.rp.places') || '{}');
        check(`at ${W}: rp.places keeps the side each kept`, [stored['ws:' + OV.P.a12] && stored['ws:' + OV.P.a12].kept, stored['ws:' + OV.P.a14] && stored['ws:' + OV.P.a14].kept], ['left', 'right']);
        await go(OV.P.a14, 'acme-14');
        check(`at ${W}: back on ACME-14: its fold as it was left, ${b14} drawn and the sidebar folded`, fold(), left14);
        await go(OV.P.a12, 'acme-12');
        check(`at ${W}: on ACME-12 once more: Changes drawn and ${a} folded`, fold(), left12);
      });
      // w134f: under 552px the sidebar is a drawer over the editor and the right slot, never folded: the
      // folds above live where the sidebar has room beside the editor but the two side slots' minimums
      // have none side by side, run in a 570px frame of the page's own (NARROWGUARD.inFrame).
      // In the 412 and 380 frames the same asks open and shut the drawer, nothing folded.
      if (NARROWGUARD.AS) {
        await w124a(NARROWGUARD.AS);
        await w125a(NARROWGUARD.AS);
      } else if (!window.NARROW) OUT.cases.push(...await NARROWGUARD.inFrame(570));
      else await part(async () => {
        const app = $1('#app'), side = $1('#sidebar'), rp = $1('#rpanel');
        const tools = () => [...document.querySelectorAll('#rstrip [data-rtool]')].filter(b => !b.classList.contains('hidden') && !b.disabled).map(b => b.dataset.rtool);
        const [a, b] = tools();
        const esc = () => (document.activeElement || document.body).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        const key = (code, mods = {}) => document.body.dispatchEvent(new KeyboardEvent('keydown', { code, key: code.replace(/^Digit/, ''), bubbles: true, cancelable: true, ...mods }));
        const state = () => ({ view: CB.views.current(), drawer: app.classList.contains('drawer-open'), leftDrawn: side.checkVisibility(), right: CB.panes.active('right'), rightDrawn: rp.checkVisibility(),
          folded: ['left', 'right'].filter(s => app.classList.contains('fold-' + s)), focusIn: side.contains(document.activeElement) });
        const shut = async () => { if (app.classList.contains('drawer-open')) { esc(); await settle(); } };
        // the right slot's pane changed with the drawer open over it: the asked pane shows, the drawer shut
        CB.panes.show(a, 'api'); await settle();
        CB.panes.show('project', 'api'); await settle();
        check(`at ${W}: the right slot on ${a}, the drawer open over it on Project (the precondition)`, state(), { view: 'project', drawer: true, leftDrawn: true, right: a, rightDrawn: true, folded: [], focusIn: true });
        CB.panes.show(b, 'api'); await settle();
        check(`at ${W}: the drawer open, panes.show('${b}'): ${b} shows, the drawer shut`, state(), { view: 'project', drawer: false, leftDrawn: false, right: b, rightDrawn: true, folded: [], focusIn: false });
        CB.panes.show(a, 'api'); await settle();
        CB.panes.show('project', 'api'); await settle();
        $1(`#rstrip [data-rtool="${b}"]`).click(); await settle();
        check(`at ${W}: the drawer open, ${b}'s strip button pressed: ${b} shows, the drawer shut`, state(), { view: 'project', drawer: false, leftDrawn: false, right: b, rightDrawn: true, folded: [], focusIn: false });
        // the left slot's view changed with the drawer shut: the drawer opens on it, the right pane under it
        CB.panes.show(a, 'api'); await settle();
        check(`at ${W}: the drawer shut on Project, ${a} shown (the precondition)`, state(), { view: 'project', drawer: false, leftDrawn: false, right: a, rightDrawn: true, folded: [], focusIn: false });
        CB.panes.show('changes', 'api'); await settle();
        check(`at ${W}: the drawer shut, panes.show('changes'): the drawer opens on Changes over ${a}`, state(), { view: 'changes', drawer: true, leftDrawn: true, right: a, rightDrawn: true, folded: [], focusIn: true });
        CB.panes.show('project', 'api'); await settle();
        await shut();
        $1('#toolstrip .vs-btn[data-view="changes"]').click(); await settle();
        check(`at ${W}: the drawer shut, the Changes strip button pressed: the drawer opens on Changes`, state(), { view: 'changes', drawer: true, leftDrawn: true, right: a, rightDrawn: true, folded: [], focusIn: true });
        await shut();
        // asking again for the view the shut drawer holds (the palette's Show Changes, Alt+0) opens it
        CB.views.show('changes', { focus: true }); await settle();
        check(`at ${W}: the drawer shut on Changes, CB.views.show('changes') again (the palette's Show Changes): the drawer opens on it`, state(), { view: 'changes', drawer: true, leftDrawn: true, right: a, rightDrawn: true, folded: [], focusIn: true });
        await shut();
        key('Digit0', { altKey: true }); await settle();
        check(`at ${W}: the drawer shut on Changes, Alt+0: the drawer opens on it`, state(), { view: 'changes', drawer: true, leftDrawn: true, right: a, rightDrawn: true, folded: [], focusIn: true });
        // Find over Changes in the drawer, closed: Changes under it, the drawer still open
        CB.panes.show('find', 'api'); await settle();
        check(`at ${W}: Find over Changes in the drawer (the precondition)`, [CB.panes.active('left'), app.classList.contains('drawer-open')], ['find', true]);
        $1('#bClose').click(); await settle();
        check(`at ${W}: Find closed in the drawer: Changes under it, the drawer open, ${a} under it`, state(), { view: 'changes', drawer: true, leftDrawn: true, right: a, rightDrawn: true, folded: [], focusIn: true });
        await shut();
        // each workspace comes back with its right pane drawn and the drawer shut: nothing folded, nothing kept
        const go = async (path, pid) => { CB.ws.open(path); await until(() => S.pid === pid, 10000, `${pid} shows`); await settle(); };
        CB.panes.show('changes', 'api'); await settle();
        await go(OV.P.a14, 'acme-14');
        check(`at ${W}: ACME-14 from ACME-12 with the drawer open: its pane drawn, the drawer shut`, [state().drawer, state().leftDrawn, state().rightDrawn, state().right, state().folded], [false, false, true, 'ticket', []]);
        await go(OV.P.a12, 'acme-12');
        // (the drawer's Changes is the drawer's alone: ACME-12 kept its left slot as the wide window has it, w134g)
        check(`at ${W}: back on ACME-12: ${a} drawn, the drawer shut, the slot on Project as the wide window has it, not the drawer's Changes`, state(), { view: 'project', drawer: false, leftDrawn: false, right: a, rightDrawn: true, folded: [], focusIn: false });
        check(`at ${W}: nothing past the window`, ['#sidebar', '#rpanel', '#center', '#rstrip', '#toolstrip'].filter(s => $1(s).checkVisibility() && $1(s).getBoundingClientRect().right > innerWidth + 0.5), []);
      });
      check('no uncaught errors', window.ERRORS || [], []);
    } catch (e) { OUT.error = String(e && e.stack || e); }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT);
  });
})();
