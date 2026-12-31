'use strict';
// walkpanecases.js: the browser test of the Walkthrough pane on the shared pane anatomy
// (walkthrough.js, pane.js), run in walkpane.html on overviewstub.js's workspaces and
// walkpanestub.js's routes: the empty state that teaches and Generate… opening the one dialog (no
// picker in the pane), a run's loading state and its failure, the one head, the steps as a list (D44:
// a click or Enter moves the editor to the step, J / K, ‹ › and F8 step with the editor following; no
// note opens in the pane, which keeps one short line of it under the picked step), the note in the
// editor under the step's line with Next and Ask, Esc leaving for the editor, a right click as the
// row's ⋯, the other walkthroughs folded, a failed run over the steps it left, the pane's actions in
// the slot head's ⋯, and per tier: rows at 380 and 520, a table with Step, Where, Repo and Note when
// maximized (with its band) and docked bottom, Enter there taking a maximized pane back to its slot,
// nothing past the pane's edge. It writes {cases: [{label, ok, got, want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(50); } return true; }
  const $1 = s => document.querySelector(s);
  const $all = s => [...document.querySelectorAll(s)];
  const vis = el => !!el && el.offsetParent !== null;
  const text = s => ($1(s) ? $1(s).textContent.replace(/\s+/g, ' ').trim() : null);

  addEventListener('DOMContentLoaded', async () => {
    try {
      await until(() => READY && CB.ws.dashData() && S.pid === 'acme-12');
      const pane = $1('#rpWalk');
      const key = (el, k, more = {}) => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...more }));
      const rows = () => $all('#tSteps .pa-row[data-step]');
      const row = i => $1(`#tSteps .pa-row[data-step="${i}"]`);
      const picked = () => rows().filter(r => r.classList.contains('sel')).map(r => +r.dataset.step);
      // inPane counts what D44 took out of the pane: a note opened in place, a detail column, a rendered note
      const inPane = () => $all('#rpWalk .tp-crx, #rpWalk .pa-detail, #rpWalk .pa-ctx, #rpWalk .wk-md').length;
      const subs = () => $all('#tSteps .tp-sub').filter(vis).map(el => el.textContent);
      const cr = i => row(i).querySelector('.tp-cr');
      const pins = () => rows().map(r => r.querySelector('.pa-num').dataset.tone || '');
      // pos is the step the list has picked; the head carries no count (the list numbers the steps, the note says "2 of 4")
      const pos = () => { const sel = $1('#tSteps .pa-row.sel[data-step]'); return sel && S.tour && S.tour.step === +sel.dataset.step ? `${+sel.dataset.step + 1} of ${rows().length}` : null; };
      // spill names what runs past the pane's edges: nothing may
      const spill = () => {
        const pr = pane.getBoundingClientRect();
        return $all('#rpWalk *').filter(vis).filter(el => { const r = el.getBoundingClientRect(); return r.width > 0 && (r.right > pr.right + 1 || r.left < pr.left - 1 || (r.height > 0 && r.bottom > pr.bottom + 1 && !el.closest('.tp-body, .wk-note, .wt-msgs'))); })
          .map(el => el.className || el.tagName).slice(0, 5);
      };
      // r16: the rail's tiles grew (a 76px rail, 62 before), so at 1280 the left slot gives 40px, by a
      // drag of its edge as the user would, for the right slot to reach the medium tier's widths asked
      const leftTo = px => { const h = $1('#splitSide'), x = h.getBoundingClientRect().left; h.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, clientX: x })); dispatchEvent(new MouseEvent('mousemove', { clientX: x - ($1('#sidebar').offsetWidth - px) })); dispatchEvent(new MouseEvent('mouseup')); };
      const width = async w => { leftTo(200); setRightWidth(w); dispatchEvent(new Event('resize')); await sleep(400); };
      // GOS are the steps the editor was moved to, LEFT the times the keyboard went back to it
      const GOS = [], realGo = goStep, realFocus = focusEditor;
      let LEFT = 0;
      // lastGo is the step being placed: goStep settles once its file is open and its note placed
      let lastGo = Promise.resolve();
      goStep = (i, o) => { GOS.push(i); return (lastGo = realGo(i, o)); };
      // walkthrough.js waits for no frame: once goStep settles, the views it marked to draw are drawn now
      const stepped = async () => { await lastGo; if (CB.draws) CB.draws.flush(); };
      focusEditor = () => { LEFT++; return realFocus(); };
      // the page is a file under <base>: a history entry of a step's place has no URL it may take
      history.replaceState = history.pushState = () => {};

      // ---- empty: it teaches, with the one grey button; no head, no picker
      CB.panes.show('walkthrough');
      if (window.WIDE) {
        // titles and places as long as an agent writes them: maximized on a wide screen they are read whole
        const long = JSON.parse(JSON.stringify(WALK));
        long.steps[0].title = 'Storage: the account configuration keeps whether exports are protected by default';
        long.steps[1].title = 'The handler reads the filters that were applied and builds the address from them';
        long.steps[2].note = 'The export streams each row to the response as it is read instead of building the whole file first, which keeps memory flat for the largest accounts and lets the browser show progress from the first byte. More follows.';
        await loadTour(JSON.stringify(long), 0, false);
        await until(() => rows().length === 4);
        CB.panes.maximize('right', true);
        dispatchEvent(new Event('resize'));
        await until(() => $1('#rpWalk .wk').hasAttribute('data-table'));
        await sleep(400);
        check(window.wide.label('Walkthrough'), window.wide.cut($1('#rpWalk .wk')), []);
        check('maximized at 2560, no note is shortened before it is drawn: its first sentence is whole, and only the column cuts it',
          [[...document.querySelectorAll('#rpWalk .wk-tr .wk-cn')].filter(n => /…$/.test(n.textContent)).length, /from the first byte\.$/.test(cr(2).querySelector('.wk-cn').textContent)], [0, true]);
        check('maximized at 2560, the header line and the rows share their columns', [...$1('#tSteps .wk-th').children].map(el => Math.round(el.getBoundingClientRect().left)), [...cr(1).children].map(el => Math.round(el.getBoundingClientRect().left)));
        // titles longer than the pane: the Step column stops at 45%, so the Note is never squeezed to nothing
        for (const st of long.steps) st.title = `${st.title}: ${'how the export keeps the filters, the order and the columns of the list through every layer it crosses, '.repeat(4)}end`;
        await loadTour(JSON.stringify(long), 0, false);
        await until(() => rows().length === 4 && /end$/.test(cr(1).querySelector('.tp-tx').textContent));
        dispatchEvent(new Event('resize'));
        await sleep(300);
        check('maximized, titles longer than the pane leave the Note its column', [cr(1).querySelector('.wk-cn').getBoundingClientRect().width > 300, cr(1).querySelector('.tp-tx').getBoundingClientRect().width <= $1('#tSteps').getBoundingClientRect().width * 0.46], [true, true]);
        return;
      }
      await width(380);
      await until(() => !!$1('#rpWalk .pa-empty'));
      check('the pane is on the shared anatomy, its name once: in the slot head', [!!$1('#rpWalk > .tp.pa.wk'), $all('#rpWalk .tp-head').filter(vis).length, WSRV.gens], [true, 0, 0]);
      check('empty teaches: a title, three rows, Generate…, one sentence', [text('#rpWalk .pa-empty .eh'), $all('#rpWalk .pa-empty .tr').length, $all('#rpWalk .pa-empty .tp-btn').map(b => b.textContent.trim()), /J and K step; the editor follows and shows the note at its line/.test(text('#rpWalk .pa-empty .tnote'))],
        ['No walkthrough yet', 3, ['Generate…'], true]);
      check('no model or effort picker in the pane', $all('#rpWalk select, #rpWalk .wt-pick, #rpWalk [data-menu]').length, 0);
      check('nothing past the edge at 380, empty', spill(), []);

      // ---- Generate… opens the one dialog with what writes it; Esc closes it and starts nothing
      $1('#rpWalk .pa-empty .tp-btn').click();
      await until(() => !!$1('.modal.wk-gen'));
      const dlg = () => $1('.modal.wk-gen');
      check('Generate… opens the dialog: agent, model, effort, Cancel and Generate', [dlg().classList.contains('wm'), $all('.modal.wk-gen select').map(s => s.id), $all('.modal.wk-gen .row-btns .btn').map(b => b.textContent.replace(/\s+/g, ' ').trim().replace(/ ?(esc|⌘↵)$/i, ''))],
        [true, ['wkAgent', 'wkModel', 'wkEffort'], ['Cancel', 'Generate']]);
      key(dlg(), 'Escape');
      await sleep(100);
      check('Esc closes the dialog; no run started', [!!dlg(), WSRV.gens], [false, 0]);

      // ---- a run: the head's state word, the hairline, skeleton rows; its failure in words, the cause in mono
      $1('#rpWalk .pa-empty .tp-btn').click();
      await until(() => !!dlg());
      $1('#wkEffort').value = 'high';
      $1('#wkEffort').dispatchEvent(new Event('change'));
      $1('.modal.wk-gen .ok').click();
      await until(() => !!$1('#wtStatus .wt-run') && /Collecting the changes/.test(text('#wtStatus')));
      check('loading: the head says Generating, the hairline shows, skeleton rows wait', [text('#wkHead .tp-key'), text('#wkHead .tp-status'), $1('#wkHead .tp-status').dataset.tone, $1('#rpWalk .wk').hasAttribute('data-busy'), !!$1('#tSteps .pa-sks'), WSRV.asked.effort],
        ['Walkthrough', 'Generating', 'prog', true, true, 'high']);
      check('nothing past the edge at 380, loading', spill(), []);
      WSRV.end();
      await until(() => !!$1('#wtStatus .pa-err'));
      check('a failed run: what failed, the cause, Try again', [text('#wtStatus .pa-err .l1'), text('#wtStatus .pa-err .why'), $all('#wtStatus .pa-err .tp-btn').map(b => b.textContent.trim()), $1('#rpWalk .wk').hasAttribute('data-busy')],
        ['Could not generate the walkthrough', 'claude ended without an answer', ['Try again', 'What the run did', 'Dismiss'], false]);
      {
        const why = getComputedStyle($1('#wtStatus .pa-err .why')), body = getComputedStyle($1('#wtStatus .pa-err .l1'));
        check('the cause is words in the pane\'s font, not code', [why.fontFamily === body.fontFamily, why.fontFamily === getComputedStyle(document.documentElement).getPropertyValue('--code-font').trim()], [true, false]);
      }
      $1('#wtStatus [data-pa="log"]').click();
      await sleep(100);
      check('What the run did shows the run\'s lines under it', text('#wtStatus .wk-log'), 'Collecting the changes');
      $1('#wtStatus [data-pa="dismiss"]').click();
      await sleep(100);

      // ---- a walkthrough: one head, the steps as rows, the shown step open in place, drawn once
      const raw = JSON.stringify(WALK);
      // polish2 M6: with motion on, a walkthrough that comes where none showed, in the same workspace,
      // brings its rows, its short line and its hint in (CB.motion.list), not at once
      CB.motion.reduced(false);
      let came = null;
      try {
        await loadTour(raw, 0, false);
        await until(() => rows().length === 4);
        const fades = el => !!el && el.getAnimations().some(x => 'opacity' in x.effect.getKeyframes()[0]);
        came = [rows().every(fades), fades($1('#tSteps .wk-sub')), fades($1('#tSteps .wk-hint'))];
      } finally { for (const an of document.getAnimations()) if (an.effect && an.effect.getTiming().iterations !== Infinity) an.finish(); CB.motion.reduced(null); }
      check('polish2 M6: a walkthrough that arrives brings its steps, its short line and its hint in', came, [true, true, true]);
      { // W118a: Walkthrough step rows' words cut where a word ends: the pane is watched (wordclip.js)
        const pn = document.querySelector('#rpWalk'), r = pn && [...pn.querySelectorAll('.tp-tx.wclip')].find(e => e.getClientRects().length && e.getBoundingClientRect().width > 0);
        check('W118a: a Walkthrough step row too long for it is cut where a word ends ("Name the support…", not "Name the support requ…")',
          r ? await WORDCUT.fill(pn, r, 'Name the support request that asks for the export and the reply it gets when the month has no invoices at all') : 'no row shown', { wclip: true, mid: [], cut: true });
      }
      check('one head: the name with its menu and ‹ ›; the place is said by the selected row alone, the chevrons name where they go', [$all('#rpWalk .tp-head').filter(vis).length, text('#wkHead .pa-keyt'), !!$1('#wkHead button.tp-key[data-pa="walks"] .pa-ic'), pos(), $all('#wkHead .pa-ib').map(b => [b.dataset.pa, b.disabled, b.title]),
        $all('#wkHead .wk-pos').length, $1('#wkHead .wk-nav').getAttribute('aria-label'), /\d+ of \d+/.test(text('#wkHead'))],
        [1, 'How Export CSV reaches the invoices', true, '1 of 4', [['prev', true, 'First step'], ['next', false, 'Next step · 2 of 4 (J, F8)']], 0, 'Step 1 of 4', false]);
      check('the steps are rows: a numbered pin, the title, file:line', [rows().map(r => [r.querySelector('.pa-num').textContent, r.querySelector('.tp-tx').textContent, r.querySelector('.tp-ev').textContent]), rows().every(r => r.querySelector('.tp-cr').offsetHeight === 26)],
        [[['1', 'The button', 'ExportButton.tsx:7'], ['2', 'The URL', 'api.ts:23'], ['3', 'The route', 'main.go:12'], ['4', 'The export', 'export.go:16']], true]);
      const sub0 = $1('#tSteps .tp-sub');
      check('the picked step is marked; under it one short line of its note, plain text on one line; no note in the pane', [picked(), pins(), subs(), sub0.previousElementSibling === row(0), sub0.offsetHeight <= 20, !!cr(0).title.includes('Export CSV links'), inPane()],
        [[0], ['on', '', '', ''], ['Export CSV links to the export of the invoices the filters show.'], true, true, true, 0]);
      check('loading a walkthrough moved no editor', GOS.slice(), []);
      check('nothing past the edge at 380', spill(), []);

      // ---- a click moves the editor to the step (D44)
      cr(2).click();
      await until(() => pos() === '3 of 4');
      check('a click moves the editor to the step; the short line follows; nothing opens in the pane', [GOS.slice(), S.tour.step, picked(), pins(), subs(), inPane()], [[2], 2, [2], ['', '', 'on', ''], ['The route of the export.'], 0]);
      // ---- Enter goes there too, and hands the editor the keyboard
      cr(1).focus();
      const leftE = LEFT;
      key(cr(1), 'Enter');
      await until(() => pos() === '2 of 4');
      const sub1 = $1('#tSteps .tp-sub');
      check('Enter moves the editor to the step and gives it the keyboard; a long note is one cut line', [GOS.slice(), S.tour.step, picked(), LEFT > leftE, sub1.textContent, sub1.offsetHeight <= 20, sub1.scrollWidth > sub1.clientWidth],
        [[2, 1], 1, [1], true, 'exportUrl builds the address from the filters that were applied, not the ones being picked.', true, true]);
      // ---- J / K step, the editor follows
      cr(1).focus();
      key(document.activeElement, 'j');
      await until(() => pos() === '3 of 4');
      key(document.activeElement, 'j');
      await until(() => pos() === '4 of 4');
      check('J steps on, the editor follows; the row keeps the keyboard', [GOS.slice(), picked(), !!document.activeElement.closest('.pa-row[data-step="3"]'), pins()], [[2, 1, 2, 3], [3], true, ['', 'ok', 'ok', 'on']]);
      key(document.activeElement, 'k');
      await until(() => pos() === '3 of 4');
      key(document.activeElement, 'k');
      await until(() => pos() === '2 of 4');
      check('K steps back', [GOS.slice(), picked(), S.tour.step], [[2, 1, 2, 3, 2, 1], [1], 1]);
      // ---- ‹ ›
      $1('#wkHead [data-pa="prev"]').click();
      await until(() => pos() === '1 of 4');
      $1('#wkHead [data-pa="next"]').click();
      await until(() => pos() === '2 of 4');
      check('‹ and › move the editor', [GOS.slice(-2), picked()], [[0, 1], [1]]);
      // MO-flows-7 (b8deep): a step change moves the list in place: the row that gains the short line
      // slides up into its place, the old short line leaves as a ghost and the new one comes in.
      // Motion on for this look, caught as it is drawn, then finished.
      {
        const durs = el => (el ? el.getAnimations().filter(x => !(x instanceof CSSAnimation) && !(x instanceof CSSTransition)).map(x => x.effect.getTiming().duration).sort((x, y) => x - y) : null);
        for (const an of document.getAnimations()) an.finish();
        CB.motion.reduced(false);
        let seen = null;
        const mo = new MutationObserver(() => {
          if (seen || pos() !== '3 of 4') return;
          const ghost = $1('#tSteps .wk-sub.mo-ghost'), sub = $1('#tSteps .wk-sub:not(.mo-ghost)');
          seen = [!!ghost && ghost.inert, durs(ghost), sub && sub.previousElementSibling.dataset.step, durs(sub), durs(row(2)), durs(row(0))];
        });
        mo.observe($1('#tSteps'), { childList: true, subtree: true });
        try {
          $1('#wkHead [data-pa="next"]').click();
          await until(() => pos() === '3 of 4' && !!seen);
        } finally { CB.motion.reduced(null); mo.disconnect(); }
        for (const an of document.getAnimations()) an.finish();
        await sleep(30);
        check('MO-flows-7: a step on: the old short line leaves as a ghost no one can click (--motion-fast), the new one comes in under the picked row (--motion-fast), that row slides up to its place (--motion-size), a row above stays still',
          seen, [true, [120], '2', [120], [170], []]);
        check('MO-flows-7: once done, one short line and no ghost', [$all('#tSteps .wk-sub').length, $all('#tSteps .mo-ghost').length], [1, 0]);
        $1('#wkHead [data-pa="prev"]').click();
        await until(() => pos() === '2 of 4');
        GOS.splice(-2);
      }
      // ---- O shows a row's step in the editor
      key(cr(3), 'o');
      await until(() => pos() === '4 of 4');
      check('O shows the row\'s step in the editor', [GOS.slice(-1), picked()], [[3], [3]]);

      // ---- the note is read in the editor, over the step's code, with Next and Ask (D44)
      const fake = () => {
        const E = { zones: [], removed: [], model: { getLineCount: () => 100 } };
        return Object.assign(E, { getModel: () => E.model, getLayoutInfo: () => ({ width: 800, contentLeft: 60, verticalScrollbarWidth: 10 }),
          changeViewZones: fn => fn({ addZone: z => { E.zones.push(z); return 'z' + E.zones.length; }, removeZone: id => E.removed.push(id), layoutZone: () => {} }),
          addOverlayWidget: w => document.body.appendChild(w.getDomNode()), removeOverlayWidget: w => w.getDomNode().remove() });
      };
      cr(1).click();
      await until(() => pos() === '2 of 4');
      await stepped();
      const ed1 = fake();
      // a walkthrough opened from the saved ones has no conversation: no Ask (a3-45)
      CB.walk.note(ed1);
      const wn = () => $all('.cb-wn').filter(el => el.dataset.step === String(S.tour.step));
      check('the whole note shows in the editor over the step\'s first line, with Back and Next; its header is the title alone (the position is said once, in the pane)', [ed1.zones.map(z => z.afterLineNumber), wn().length, /It reuses listQuery/.test(wn()[0].textContent.replace(/\s+/g, ' ')), !wn()[0].textContent.includes('**'), $all('.cb-wn [data-wn]').map(b => b.textContent.replace(/\s+/g, '')), text('.cb-wn .cb-wn-h')],
        [[22], 1, true, true, ['BackK', 'NextJ'], 'The URL']);
      const leftA = LEFT;
      $1('.cb-wn [data-wn="next"]').click();
      await until(() => pos() === '3 of 4');
      await stepped();
      check('Next in the editor steps on; the note of the step left is taken away', [GOS.slice(-1), ed1.removed, $all('.cb-wn').filter(el => el.dataset.step === '1').length], [[2], ['z1'], 0]);
      check('Next hands the keyboard to the editor until the next note is placed', LEFT > leftA, true);
      // a3-44: Back in the note, K and J from the note, and the note sliding in from the side stepped from
      const ed2 = fake();
      CB.walk.note(ed2);
      check('the note of the step after slides in forwards', $1('.cb-wn .cb-wn-in').classList.contains('fwd'), true);
      check('and takes the keyboard, so J and K keep stepping and never type into the code', document.activeElement === $1('.cb-wn'), true);
      const left1 = LEFT;
      $1('.cb-wn [data-wn="back"]').click();
      await until(() => pos() === '2 of 4');
      await stepped();
      check('Back in the note goes one step back, the keyboard with the editor', [GOS.slice(-1), LEFT > left1], [[1], true]);
      const edB = fake();
      CB.walk.note(edB);
      check('the note of the step before slides in backwards', $1('.cb-wn .cb-wn-in').classList.contains('back'), true);
      key($1('.cb-wn'), 'j');
      await until(() => pos() === '3 of 4');
      CB.walk.note(fake());
      key($1('.cb-wn'), 'k');
      await until(() => pos() === '2 of 4');
      check('J and K step from the note itself', GOS.slice(-2), [2, 1]);
      CB.walk.note(fake());
      cr(0).click();
      await until(() => pos() === '1 of 4');
      await stepped();
      CB.walk.note(fake());
      check('the first step\'s Back is there but off: the buttons never move', $all('.cb-wn [data-wn]').map(b => [b.dataset.wn, b.disabled]).slice(0, 2), [['back', true], ['next', false]]);
      cr(3).click();
      await until(() => pos() === '4 of 4');
      await stepped();
      const ed3 = fake();
      CB.walk.note(ed3);
      check('the last step\'s Next is off', [ed3.zones.map(z => z.afterLineNumber), $all('.cb-wn [data-wn]').map(b => [b.dataset.wn, b.disabled]).slice(0, 2)], [[15], [['back', false], ['next', true]]]);
      CB.walk.note();
      await sleep(50);

      // ---- right click = the row's ⋯
      row(1).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 900, clientY: 200 }));
      await sleep(100);
      check('a right click opens the step\'s menu', [CB.menu.isOpen(), $all('.cb-menu .mi').map(m => m.textContent.replace(/\s+/g, ' ').trim())], [true, ['Show in editorO']]); // no Ask for a walkthrough with no conversation (a3-45)
      CB.menu.close();

      // ---- Esc returns to the editor; F8 steps from the pane
      cr(0).click();
      await until(() => pos() === '1 of 4');
      cr(0).focus();
      const left0 = LEFT;
      key(document.activeElement, 'Escape');
      await sleep(100);
      check('Esc goes back to the editor at once: no row to close first', [LEFT > left0, picked()], [true, [0]]);
      cr(1).focus();
      key(document.activeElement, 'F8');
      await until(() => pos() === '2 of 4');
      check('F8 steps on from the pane as from the editor', [S.tour.step, picked()], [1, [1]]);
      cr(0).click();
      await until(() => pos() === '1 of 4');

      // ---- the other walkthroughs, folded; the head's menu lists them and Generate…
      WSRV.tours = [{ id: 't1', title: WALK.title, encoded: raw, steps: 4, project: 'acme-12', created: new Date().toISOString() },
        { id: 't2', title: 'How the dialog closes', encoded: JSON.stringify({ title: 'How the dialog closes', steps: [{ title: 'Esc', file: 'web/src/dialog.ts', lines: '4', note: 'Closes.' }] }), steps: 1, project: 'acme-12', created: new Date().toISOString() }];
      CB.walk.draw(true);
      await until(() => !!$1('#tSteps .pa-fold'));
      check('the other walkthroughs fold to one line under the steps', [text('#tSteps .pa-fold > summary'), $1('#tSteps .pa-fold').open, $all('#tSteps .pa-fold .pa-row').map(r => r.querySelector('.tp-tx').textContent)],
        ['Other walkthroughs1', false, ['How the dialog closes']]);
      $1('#wkHead [data-pa="walks"]').click();
      await sleep(100);
      check('the name\'s menu picks a walkthrough, each with when it was saved, and holds Generate…', $all('#menu .mi').map(m => m.textContent.replace(/\s+/g, ' ').trim()), ['✓How Export CSV reaches the invoices4 steps · now', 'How the dialog closes1 step · now', 'Generate…']);
      hideMenu();

      // A2-68: a long name ends in an ellipsis, its full words in the row's tooltip; the steps and
      // the age always show whole, and the menu never scrolls sideways
      const long = 'How the invoice export walks from the filter bar through the query builder, the CSV writer and the download route';
      WSRV.tours.push({ id: 't3', title: long, encoded: JSON.stringify({ title: long, steps: [{ title: 'A', file: 'api/export.go', lines: '1', note: 'x' }] }), steps: 12, project: 'acme-12', created: new Date(Date.now() - 3 * 3600e3).toISOString() });
      CB.walk.draw(true);
      await sleep(150);
      $1('#wkHead [data-pa="walks"]').click();
      await sleep(100);
      const lrow = $all('#menu .mi').find(m => m.textContent.includes('query builder')), name = lrow && lrow.querySelector('.cb-mlabel'), hint = lrow && lrow.querySelector('.cb-mhint');
      const menu = $1('#menu'), rr = lrow && lrow.getBoundingClientRect(), hr = hint && hint.getBoundingClientRect();
      check('owner A2-68 (r16, the one menu): a long walkthrough name wraps, none cut, its words in the tooltip too; "12 steps · 3h ago" shows whole, inside the row, the menu never scrolling sideways',
        lrow && [name.getBoundingClientRect().height > 20 ? 'wraps' : 'one line', name.scrollWidth <= name.clientWidth + 1, lrow.title.split('\n')[0], hint.textContent, hint.scrollWidth <= hint.clientWidth + 1, hr.right <= rr.right + 0.5, menu.scrollWidth <= menu.clientWidth + 1],
        ['wraps', true, long, '12 steps · 3h ago', true, true, true]);
      hideMenu();
      WSRV.tours.pop();
      CB.walk.draw(true);
      await sleep(100);

      // ---- Delete of a saved walkthrough (notify-core): a hold with no question; it leaves the fold at
      // once, and its Undo brings it back with nothing deleted
      const tourHold = notifyutil.LIFE.hold;
      notifyutil.LIFE.hold = 60000;
      const t2row = () => $all('#tSteps .pa-fold .pa-row').find(r => (r.querySelector('.tp-tx') || {}).textContent === 'How the dialog closes');
      t2row().dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 900, clientY: 300 }));
      await sleep(100);
      const delItem = $all('#menu .mi, .cb-menu .mi').find(m => /^Delete/.test(m.textContent.trim()));
      check('a saved walkthrough\'s menu offers Delete, with no ellipsis: it asks nothing', delItem && delItem.textContent.replace(/\s+/g, ' ').trim(), 'Delete');
      delItem.click();
      await until(() => !t2row() && !!$1('#toast > .nb:not(.mo-ghost) .nb-undo'), 3000);
      check('Delete is a hold: no question, the walkthrough off the fold at once, nothing deleted yet',
        [!!$1('.modal'), !!t2row(), $all('#toast > .nb:not(.mo-ghost)').at(-1).querySelector('.nb-t').textContent, WSRV.deleted], [false, false, 'Deleting the walkthrough “How the dialog closes”', []]);
      $all('#toast > .nb:not(.mo-ghost)').at(-1).querySelector('.nb-undo').click();
      await until(() => !!t2row(), 3000);
      check('its Undo brings it back and deletes nothing', [!!t2row(), WSRV.deleted], [true, []]);
      notifyutil.LIFE.hold = tourHold;

      // ---- the pane's actions are in the slot head's ⋯, Refresh among them; none in the pane
      $1('.pane-head[data-slot="right"] [data-act="menu"]').click();
      await sleep(100);
      const items = $all('#menu .mi').map(m => m.textContent.replace(/\s+/g, ' ').trim());
      check('the slot head\'s ⋯ holds the pane\'s actions above the layout\'s', [items.slice(0, 4), $all('#rpWalk [title*="Refresh"], #rpWalk .icon-btn').length], [['Generate…', 'Copy link', 'Close walkthrough', 'Refresh'], 0]);
      hideMenu();

      // ---- a failed run over the steps it left
      WSRV.why = 'claude ended without an answer';
      CB.walk.generate({ force: true });
      await until(() => !!$1('#wtStatus .wt-run'));
      check('a run over a walkthrough: the head says so, the steps stay', [text('#wkHead .tp-status'), rows().length, !!$1('#tSteps .pa-sks')], ['Generating', 4, false]);
      WSRV.end();
      // A2-69: over a walkthrough that is open the failure is the app's error toast, with Try again and
      // Copy and the raw failure its tooltip; nothing stands above the steps
      const failToast = () => $all('#toast > .nb:not(.mo-ghost)').find(t => /not written/.test(t.textContent));
      await until(() => !!failToast() || /not written/.test(text('#wtStatus') || ''));
      const ft = failToast() || document.createElement('div');
      check('A2-69: over a walkthrough that is open the failure is a failure pill with Try again and Copy, the raw failure its second line; nothing above the steps',
        [(ft.querySelector('.nb-t') || {}).textContent || null, ft.dataset.kind || null, [...ft.querySelectorAll('[data-nb="retry"], [data-nb="copy"]')].map(b => b.textContent), (ft.querySelector('.nb-w small') || {}).textContent || '', text('#wtStatus'), rows().length],
        ['A new walkthrough was not written', 'fail', ['Try again', 'Copy'], 'claude ended without an answer', '', 4]);
      check('nothing past the edge at 380, the error over the steps', spill(), []);
      // a3-43: the error belongs to the walkthrough it failed over; another one rendering clears it
      const other = title => { $1('#tSteps .pa-fold').open = true; return $all('#tSteps .pa-fold .pa-row').find(r => r.textContent.includes(title)).querySelector('.tp-cr'); };
      other('How the dialog closes').click();
      await until(() => rows().length === 1);
      await sleep(200);
      await until(() => !CB.notify._store().all().some(r => r.kind === 'fail' && r.text === 'A new walkthrough was not written'), 3000);
      check('opening another walkthrough clears the failed run\'s error, its toast too, and forgets its record (no longer true)',
        [$all('#wtStatus .pa-err').length, text('#wkHead .tp-key'), !!failToast(), CB.notify._store().all().some(r => r.kind === 'fail' && r.text === 'A new walkthrough was not written')], [0, 'How the dialog closes', false, false]);
      other(WALK.title).click();
      await until(() => rows().length === 4);
      await sleep(200);
      check('and it does not come back with the first one', $all('#wtStatus .pa-err').length, 0);

      // ---- pa-scale (D43), by the pane's own size: narrow 380, medium 520, wide = maximized, short = docked bottom
      const wk = () => $1('#rpWalk .wk'), tier = () => { CB.walk.tier(); return wk().dataset.tier; };
      const bx = sel => { const r = $1(sel).getBoundingClientRect(); return { l: Math.round(r.left), t: Math.round(r.top), w: Math.round(r.width), r: Math.round(r.right) }; };
      setRightWidth(380); // without the window's resize, which puts the slot back at its kept width
      await sleep(400);
      const heads = () => $all('#tSteps .wk-th > span').map(el => el.textContent);
      const cells = i => [...cr(i).children].slice(1).map(el => el.textContent);
      check('narrow (380): rows, the short line under the picked step, no table, no note, nothing past the edge', [Math.round(pane.getBoundingClientRect().width) <= 420 ? tier() : 'narrow', spill(), wk().hasAttribute('data-table'), heads(), subs().length, inPane()], ['narrow', [], false, [], 1, 0]);
      await width(520);
      check('medium (520): rows still, nothing past the edge', [tier(), spill(), wk().hasAttribute('data-table'), heads(), subs().length, inPane()], ['medium', [], false, [], 1, 0]);
      check('the collapsed line, the strip icon\'s tooltip: the step shown', [CB.pane.summaryOf('walkthrough'), paneutil.collapsedLine('Walkthrough', CB.pane.summaryOf('walkthrough'))], [`Step ${S.tour.step + 1} of 4`, `Walkthrough · Step ${S.tour.step + 1} of 4`]);
      CB.panes.maximize('right', true);
      dispatchEvent(new Event('resize'));
      await until(() => wk().hasAttribute('data-table'));
      await sleep(200);
      const mw = Math.round(wk().getBoundingClientRect().width), ml = bx('#tSteps');
      const noteHead = $all('#tSteps .wk-th > span')[4].getBoundingClientRect(), noteCell = cr(1).querySelector('.wk-cn').getBoundingClientRect();
      check('wide (maximized): the steps are a table over the whole width with a header line: Step, Where, Repo, Note; no note column', [tier(), spill(), heads(), cells(1), ml.w >= mw - 2, Math.abs(noteHead.left - noteCell.left) <= 1, picked(), inPane(), rows().every(r => r.querySelector('.tp-cr').offsetHeight === 26)],
        ['wide', [], ['', 'Step', 'Where', 'Repo', 'Note'], ['The URL', 'web/src/api.ts:23', 'web', 'exportUrl builds the address from the filters that were applied, not the ones being picked.'], true, true, [0], 0, true]);
      check('wide has a band on top: the steps as segments; the step shown is the table\'s selected row alone, the position the head\'s', [!!$1('#wkBand .wk-bpos'), $all('#wkBand .tp-segi').length, text('#wkBand'), bx('#wkBand').t < ml.t],
        [false, 4, '', true]);
      { // b8deep r20: a step change keeps the band's segments and sets their state on them, so their
        // colours ease (pane.css: background-color and box-shadow over --motion-size); none is swapped
        const segs = $all('#wkBand .tp-segi'), st = () => $all('#wkBand .tp-segi').map(x => x.dataset.st);
        const was = st();
        cr(0).focus();
        key(document.activeElement, 'j');
        await until(() => st().join() !== was.join());
        const tr = getComputedStyle($all('#wkBand .tp-segi')[0] || document.body).transitionProperty;
        check('the band on a step change: the same segments, their state set on them, a transition on their colour',
          [$all('#wkBand .tp-segi').every((x, i) => x === segs[i]), st().filter(x => x === 'run').length, /background-color/.test(tr) && /box-shadow/.test(tr)], [true, 1, true]);
        key(document.activeElement, 'k');
        const back = ['run', 'ok', ...was.slice(2)];
        await until(() => st().join() === back.join());
        check('K back: the first step runs again, the one J visited is done', st(), back);
        GOS.splice(-2);
      }
      check('maximized, the hint says what Enter does: the editor is under the pane', [/Enter shows the step in the editor/.test(text('#tSteps .wk-hint')), /editor follows/.test(text('#tSteps .wk-hint'))], [true, false]);
      check('wide, no cell is cut while the table has room: Step and Where are as wide as their text', rows().flatMap(r => [...r.querySelectorAll('.tp-tx, .wk-cw, .wk-cr')].filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.textContent)), []);
      check('the numbered badge has its own 28px column inside the row\'s 12px inset: none is cut at the edge', rows().map(r => { const b = r.querySelector('.pa-num').getBoundingClientRect(), c = r.getBoundingClientRect(); return b.left - c.left >= 12 && b.width === 16 && getComputedStyle(r.querySelector('.pa-num')).textAlign === 'center'; }).every(Boolean), true);
      check('the other walkthroughs stay the fold under the steps', [!!$1('#tSteps .pa-fold'), !!(row(3).compareDocumentPosition($1('#tSteps .pa-fold')) & Node.DOCUMENT_POSITION_FOLLOWING)], [true, true]);
      // ---- maximized: J keeps the pane, Enter opens the step and takes the pane back to its slot
      cr(0).focus();
      key(document.activeElement, 'j');
      await until(() => pos() === '2 of 4');
      const stillMax = slotMax('right');
      key(document.activeElement, 'Enter');
      await until(() => !slotMax('right'));
      await sleep(300);
      check('maximized, J steps and the pane stays; Enter opens the step and returns the pane to its slot', [stillMax, slotMax('right'), S.tour.step, GOS.slice(-2)], [true, false, 1, [1, 1]]);
      CB.panes.maximize('right', true);
      dispatchEvent(new Event('resize'));
      await until(() => wk().hasAttribute('data-table'));
      cr(2).click();
      await until(() => !slotMax('right'));
      check('maximized, a click opens the step and returns the pane to its slot', [slotMax('right'), S.tour.step], [false, 2]);
      CB.panes.maximize('right', false);
      CB.dock.move('walkthrough', 'bottom');
      CB.panes.show('walkthrough');
      await until(() => !!pane.closest('#bpanel') && vis(pane));
      dispatchEvent(new Event('resize'));
      await sleep(400);
      let bw = Math.round(wk().getBoundingClientRect().width);
      check('docked bottom the tier is the pane\'s own size\'s: under 760 it is rows', [tier(), wk().hasAttribute('data-table')], [paneutil.tierOf(bw, wk().getBoundingClientRect().height), bw >= 760]);
      if (bw < 760) {
        // beside the left and right panes the bottom slot is under 760: hide them so the short tier shows
        for (const slot of ['left', 'right']) if (CB.panes.minimize) CB.panes.minimize(slot);
        dispatchEvent(new Event('resize'));
        await sleep(500);
        bw = Math.round(wk().getBoundingClientRect().width);
      }
      if (bw >= 760) {
        await until(() => wk().hasAttribute('data-table') && !!$1('#tSteps .wk-th'));
        await sleep(200);
        const short = wk().getBoundingClientRect().height < 420;
        check('short (docked bottom, 760 or wider): the table with the Note column, no band, no note column, one head', [tier(), spill(), heads(), cells(3), short ? $1('#wkBand').innerHTML : '', inPane(), $all('#rpWalk .tp-head').filter(vis).length],
          [short ? 'short' : 'wide', [], ['', 'Step', 'Where', 'Repo', 'Note'], ['The export', 'api/export.go:16', 'api', 'A row per invoice, seven columns.'], '', 0, 1]);
        cr(3).click();
        await until(() => S.tour.step === 3);
        check('short, a click moves the editor to that step', [S.tour.step, GOS.slice(-1), picked()], [3, [3], [3]]);
      } else check('the bottom slot does not reach 760 in this window: it stays rows, nothing past the edge', [tier() === 'short', spill()], [false, []]);
      CB.dock.move('walkthrough', 'right');
      // ---- closing the walkthrough takes its note out of the editor
      const edX = fake();
      CB.walk.note(edX);
      const placed = $all('.cb-wn').length;
      endTour();
      await sleep(100);
      check('closing the walkthrough takes the note out of the editor', [placed > 0, $all('.cb-wn').length, edX.removed.length], [true, 0, 1]);
      {
        // a tour of many steps, short titles beside long ones and long notes, maximized on a laptop:
        // no row keeps room it does not use while its title or note is cut
        const many = JSON.parse(JSON.stringify(WALK)), base = many.steps[0];
        many.steps = Array.from({ length: 14 }, (_, i) => ({ ...base, title: i % 3 ? `Step ${i + 1}: where the filters are read` : `Step ${i + 1}: the handler reads the filters that were applied to the list, validates each of them and builds the address of the export from them`,
          note: `The export streams each row to the response as it is read instead of building the whole file first, which keeps memory flat for the largest accounts (${i + 1}). A second sentence that is not drawn.` }));
        await loadTour(JSON.stringify(many), 0, false);
        await until(() => rows().length === 14);
        CB.dock.move('walkthrough', 'right');
        CB.panes.show('walkthrough');
        CB.panes.maximize('right', true);
        dispatchEvent(new Event('resize'));
        await until(() => wk().hasAttribute('data-table'));
        await sleep(300);
        check('a long tour maximized on a laptop: no title or note is cut beside room its row does not use', window.wide.cut($1('#rpWalk .wk')), []);
        // clamped lists what a line clamp or a fixed height cuts (wide.cut sees only a width cut)
        // while the pane has more than wide.FREE of width no ink is in, or the list has that much height left
        const clamped = root => {
          const rr = root.getBoundingClientRect(), paneFree = window.wide.free(window.wide.ink(root), rr.left, rr.right), sc = root.querySelector('.wk-list'), below = sc ? sc.clientHeight - sc.scrollHeight : 0;
          return [...root.querySelectorAll('.wk-tr .tp-cr > *')].filter(el => el.offsetParent && el.scrollHeight > el.clientHeight + 1 && /hidden|clip/.test(getComputedStyle(el).overflowY) && (paneFree > window.wide.FREE || below >= 0))
            .map(el => `${String(el.className).split(' ')[0]} "${el.textContent.trim().slice(0, 30)}"`).slice(0, 6);
        };
        check('maximized, no title or note is clamped to fewer lines than it has', clamped($1('#rpWalk .wk')), []);
        CB.panes.maximize('right', false);
        CB.dock.move('walkthrough', 'bottom');
        CB.panes.show('walkthrough');
        dispatchEvent(new Event('resize'));
        await until(() => wk() && wk().offsetParent && $all('#rpWalk .wk-tr, #rpWalk .pa-row[data-step]').length >= 14, 3000);
        await sleep(300);
        check('docked bottom, the tour cuts and clamps nothing beside free room either', [window.wide.cut(wk()), clamped(wk())], [[], []]);
        CB.dock.move('walkthrough', 'right');
        CB.panes.show('walkthrough');
      }
      // the one answer state at boot (b8deep r19): before CB.boot.done no workspace is loading, never
      // "No workspace here" (panes' reload sampling saw it flash for ~80ms in #rpanel); once booted it
      // says so
      {
        CB.panes.show('walkthrough');
        await sleep(50);
        const activeWas = CB.ws.active, doneWas = CB.boot.done, words = () => /No workspace here/.test($1('#rpWalk').textContent);
        CB.ws.active = () => null;
        CB.boot.done = false;
        try {
          CB.walk.draw(true);
          await sleep(100);
          const early = [words(), !!$1('#tSteps .pa-sks')];
          await sleep(350);
          const later = [words(), !!$1('#tSteps .pa-sks')];
          CB.boot.done = true;
          CB.walk.draw(true);
          await sleep(100);
          check('no workspace while the page boots: nothing at first, the skeleton after 300ms, never "No workspace here"; booted, it says so',
            [early, later, words()], [[false, false], [false, true], true]);
        } finally { CB.ws.active = activeWas; CB.boot.done = doneWas; CB.pane.answered('walk-boot'); }
        CB.walk.draw(true);
      }
      check('w133c: every titled element shown at the end shows its tooltip in the app popover', await tipSweep(document), []);
      check('the page threw no error', ERRORS, []);
    } catch (err) { OUT.error = String((err && err.stack) || err); } finally {
      OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
      document.getElementById('out').textContent = JSON.stringify(OUT, null, 1);
    }
  });
})();
