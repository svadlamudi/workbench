'use strict';
// hidden-reviewcases.js: the hidden-buttons sweep (w127e) on the review tab (review.js), run in
// hidden-review.html (run.mjs). What the state rules out keeps its place, off, saying why, and a
// click on it does nothing: the toolbar's Undo Revert with nothing reverted; the Unreviewed only
// chip, always there, pressed or not (a toggle: it is never off); the menu's Undo revert and Reword
// reviewer drafts…, off, why their second line; an outdated comment's Discard once it was sent with
// a round; an edit's Show original when the words were not reworded (a reviewer draft's Use agent's words:
// commentspanecases.js). A draft of yours is added before the review loads. It writes {cases: [{label, ok, got, want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label: `w127e: ${label}`, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(20); } return true; }
  const q = s => document.querySelector(s);
  const qa = s => [...document.querySelectorAll(s)];
  const words = el => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
  const off = el => (el ? [words(el) || el.getAttribute('aria-label'), el.disabled === true, el.title] : null);
  const shown = el => !!el && el.getClientRects().length > 0;

  const { SPACE } = ROUNDS, iso = t => new Date(t).toISOString(), now = Date.now();
  const draft = (id, start, extra) => ({ id, file: 'api/store.go', side: 'new', start, end: start, anchor: 'x', body: `draft ${id}`, status: 'draft', round: 0, created: iso(now), updated: iso(now), ...extra });
  REVIEW.comments.push(draft('d1', 3, { body: 'Say why three tries.' }));
  // p1, posted to GitHub: its card keeps Reword…, off (w127e); in a 100px tab it folds into the head's ⋯ (w127j)
  REVIEW.comments.push(draft('p1', 5, { body: 'Posted already.', status: 'open', github: 'https://github.com/acme/api/pull/7#pullrequestreview-1' }));

  addEventListener('DOMContentLoaded', async () => {
    try {
      await until(() => window.READY && S.pid === 'acme-12' && !!CB.reviews.state(SPACE), 30000, 'the app is ready');
      const path = SPACE + '/api/store.go';
      await CB.groups.open(path, { kind: 'review', preview: true, focus: true });
      await until(() => !!q('.cb-review .cb-rv-bar') && monaco.editor.getDiffEditors().length > 0 && monaco.editor.getDiffEditors().every(d => !!d.getDiffComputationResult()), 30000, 'the review tab and its diff');
      const t = CB.review.list().find(x => x.path === path), bar = q('.cb-review .cb-rv-bar');
      const saves = SAVES.length;

      // ---- the toolbar, in a tab wide enough for its wide form (w127j: under that it is snug, the
      // filter in the ⋯)
      const rv0 = q('.cb-review');
      check('w127j: opened in a tab too narrow for the wide bar, it is snug from the first: nothing in it cut, its ⋯ inside it',
        [rv0.clientWidth < 905, rv0.classList.contains('cb-rv-snug'), bar.scrollWidth <= bar.clientWidth, bar.querySelector('[data-a="more"]').getBoundingClientRect().right <= bar.getBoundingClientRect().right + 0.5], [true, true, true, true]);
      rv0.style.width = '1000px'; rv0.style.flex = 'none';
      await until(() => { dispatchEvent(new Event('resize')); return rv0.clientWidth === 1000 && !rv0.classList.contains('cb-rv-snug'); }, 5000, 'the review tab at 1000px, its bar wide');
      const undo = bar.querySelector('[data-a="undoRevert"]');
      check('the toolbar keeps Undo Revert with nothing reverted: shown, off, saying why', [shown(undo), undo.disabled, undo.title, undo.getAttribute('aria-label')], [true, true, 'Nothing reverted to undo', 'Undo Revert']);
      undo.click();
      await sleep(150);
      check('a click on it saves nothing', SAVES.length - saves, 0);
      const chip = bar.querySelector('[data-a="filter"]');
      check('the Unreviewed only chip is always there, not pressed, saying what a press does',
        [shown(chip), chip.disabled, chip.getAttribute('aria-pressed'), chip.title], [true, false, 'false', 'F7 steps through every change: press for the unreviewed ones only (U)']);
      chip.click();
      await until(() => chip.getAttribute('aria-pressed') === 'true', 3000, 'the chip pressed');
      check('pressed, it says so, and what a press does now', [chip.getAttribute('aria-pressed'), chip.title], ['true', 'F7 steps through unreviewed changes only: press for every change (U)']);
      chip.click();
      await until(() => chip.getAttribute('aria-pressed') === 'false', 3000, 'the chip let go');

      // ---- w127j: what the bar holds changes its width with no resize: Editing's words do; the bar
      // fits again at once, snug where its wide form no longer fits
      {
        const rvw = q('.cb-review'), widthIn = mode => { t.setMode(mode); frame(); };
        const frame = () => { if (window.CB && CB.draws) CB.draws.flush(); };
        rvw.style.width = Math.ceil(bar.scrollWidth - bar.querySelector('.spacer').getBoundingClientRect().width + 4) + 'px';
        await until(() => { dispatchEvent(new Event('resize')); return !rvw.classList.contains('cb-rv-snug') && bar.scrollWidth <= bar.clientWidth; }, 5000, 'the wide bar just fitting');
        widthIn('edit');
        await until(() => t.mode === 'edit', 3000, 'editing');
        await sleep(100);
        check('w127j: just wide enough for the wide bar, Editing\'s words make it snug: nothing cut', [rvw.classList.contains('cb-rv-snug'), bar.scrollWidth <= bar.clientWidth], [true, true]);
        widthIn('review');
        await until(() => t.mode !== 'edit', 3000, 'reviewing again');
        rvw.style.width = '1000px';
        await until(() => { dispatchEvent(new Event('resize')); return rvw.clientWidth === 1000 && !rvw.classList.contains('cb-rv-snug'); }, 5000, 'the review tab at 1000px again');
      }

      // ---- w130c2: the bar's words change after its last fit (a diff computed while the tab opened
      // turns the count's "…" into "1 difference, 0 reviewed"; here the file counter, as the changes
      // grow to 1,002 files): renderBar fits the bar again itself, there and then, with no resize for
      // fitLayout to see. Checked in the same task as renderBar, so no ResizeObserver or timer has
      // fitted it meanwhile.
      {
        const rvw = q('.cb-review'), was = S.changes;
        // fitted: a rendering update has run the tab's ResizeObserver (after the frame's callbacks), so its
        // fit of the width set has come: a check made before it would see the bar unfitted
        const fitted = () => new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)));
        rvw.style.width = Math.ceil(bar.scrollWidth - bar.querySelector('.spacer').getBoundingClientRect().width + 4) + 'px';
        await fitted();
        check('w130c2: just wide enough for the wide bar, fitted: wide, nothing cut', [rvw.classList.contains('cb-rv-snug'), bar.scrollWidth <= bar.clientWidth], [false, true]);
        const before = words(bar);
        S.changes = { ...was, files: [...was.files, ...Array.from({ length: 1000 }, (_, i) => ({ path: `${SPACE}/zz/f${i}.go`, rel: `zz/f${i}.go`, status: 'M' }))] };
        CB.emit('round-files', { workspace: SPACE });
        check('w130c2: the file counter widens a bar just fitting after its last fit: renderBar makes it snug at once, nothing cut',
          [before.includes('of 2'), words(bar).includes('of 1,002'), rvw.classList.contains('cb-rv-snug'), bar.scrollWidth <= bar.clientWidth], [true, true, true, true]);
        S.changes = was;
        CB.emit('round-files', { workspace: SPACE });
        await fitted();
        rvw.style.width = '1000px';
        await until(() => { dispatchEvent(new Event('resize')); return rvw.clientWidth === 1000 && !rvw.classList.contains('cb-rv-snug'); }, 5000, 'the review tab at 1000px once more');
      }

      // ---- narrow (480px), the chip gives way to the ⋯, which holds it with its check, and only what is away
      {
        const rv = q('.cb-review');
        rv.style.width = '480px'; rv.style.flex = 'none';
        await until(() => { dispatchEvent(new Event('resize')); return rv.clientWidth === 480 && rv.classList.contains('cb-rv-narrow'); }, 5000, 'the review tab at 480px');
        const more = bar.querySelector('[data-a="more"]');
        check('at 480px the chip is away and the ⋯ shown', [shown(chip), shown(more), bar.scrollWidth <= bar.clientWidth], [false, true, true]);
        more.click();
        await until(() => qa('.cb-menu').some(m => m.getClientRects().length), 3000, 'the ⋯ opens');
        const menu = qa('.cb-menu').find(m => m.getClientRects().length);
        check('its ⋯ holds Unreviewed only, not checked, and nothing the bar still shows', [...menu.querySelectorAll('[role="menuitem"]')].map(m => [words(m.querySelector('.cb-mlabel')), words(m.querySelector('.cb-mcheck'))]), [['Unreviewed only', '']]);
        CB.menu.close();

        // ---- w127j: from 400 to 466px the narrow bar (Undo Revert and the ⋯ always drawn, w127e) did
        // not fit, its ⋯ cut off at the edge: the bar goes tight wherever it does not fit, Undo Revert
        // to the ⋯ with the rest, off there with its why
        const inBar = el => { const r = el.getBoundingClientRect(), c = bar.getBoundingClientRect(); return r.left >= c.left - 0.5 && r.right <= c.right + 0.5; };
        const at = async w => {
          rv.style.width = w + 'px';
          await until(() => { dispatchEvent(new Event('resize')); return rv.clientWidth === w; }, 5000, `the review tab at ${w}px`);
          await sleep(60);
          return [bar.scrollWidth <= bar.clientWidth, shown(more), shown(more) && inBar(more), shown(undo)];
        };
        check('w127j: at 450px the bar fits: its ⋯ shown and inside it, Undo Revert gone to it', await at(450), [true, true, true, false]);
        more.click();
        await until(() => qa('.cb-menu').some(m => m.getClientRects().length), 3000, 'the ⋯ opens at 450px');
        {
          const m = qa('.cb-menu').find(x => x.getClientRects().length), rows = [...m.querySelectorAll('[role="menuitem"]')];
          const ur = rows.find(r => words(r.querySelector('.cb-mlabel')) === 'Undo revert');
          check('w127j: its ⋯ holds Undo revert, off, its why the second line and tooltip', ur && [ur.getAttribute('aria-disabled') === 'true' || ur.classList.contains('disabled'), words(ur.querySelector('.cb-mdesc')), ur.title], [true, 'Nothing reverted to undo', 'Nothing reverted to undo']);
          const saves = SAVES.length;
          if (ur) ur.click();
          await sleep(150);
          check('w127j: a click on it saves nothing', SAVES.length - saves, 0);
          CB.menu.close();
        }
        check('w127j: at 200px the bar fits too', await at(200), [true, true, true, false]);
        {
          // a 412px window's editor beside the sidebar is about 100px: tight does not fit; tiny, the mode
          // and the ⋯ alone, the differences' arrows, Jump to source and Ask in the ⋯ with the rest
          const got = await at(100);
          const drawn = [...bar.querySelectorAll('button')].filter(x => shown(x)).map(x => x.dataset.a);
          check('w127j: at 100px the bar fits: the mode and its ⋯ alone, inside it', [got, drawn, rv.classList.contains('cb-rv-tiny')], [[true, true, true, false], ['mode', 'more'], true]);
          more.click();
          await until(() => qa('.cb-menu').some(m => m.getClientRects().length), 3000, 'the ⋯ opens at 100px');
          const m = qa('.cb-menu').find(x => x.getClientRects().length), labels = [...m.querySelectorAll('[role="menuitem"]')].map(r => words(r.querySelector('.cb-mlabel')));
          check('w127j: its ⋯ holds the differences\' arrows, Jump to source and Ask, then the rest',
            labels.slice(0, 4).concat(labels.filter(l => /^(Undo revert|Previous file|Next file|Unreviewed only)$/.test(l))),
            ['Previous difference', 'Next difference', 'Jump to source', 'Ask the agent about this change', 'Previous file', 'Next file', 'Undo revert', 'Unreviewed only']);
          CB.menu.close();
          // the posted comment's card at 100px: its head's actions, Reword… off among them, fold into its ⋯
          const head = q('.cb-review .cb-cm[data-id="p1"] .cb-cm-head');
          await until(() => !!head && head.classList.contains('cb-cm-folded'), 5000, 'the posted card\'s head folded');
          const hb = head ? head.getBoundingClientRect() : null, past = head ? [...head.children].filter(x => x.getClientRects().length && x.getBoundingClientRect().right > hb.right + 0.5).map(x => x.className) : null;
          const fold = head && head.querySelector('.cb-cm-fold');
          check('w127j: at 100px the posted card\'s head fits: nothing past its edge, its actions in its ⋯', [past, shown(fold), head && [...head.querySelectorAll('.cb-cm-act')].some(shown)], [[], true, false]);
          if (fold) {
            fold.click();
            await until(() => qa('.cb-menu').some(m => m.getClientRects().length), 3000, 'the card\'s ⋯ opens');
            check('w127j: the card\'s ⋯ says its menu shows', fold.getAttribute('aria-expanded'), 'true');
            const m = qa('.cb-menu').find(x => x.getClientRects().length), rows = [...m.querySelectorAll('[role="menuitem"]')];
            check('w127j: its ⋯ holds its actions, Reword… off with its why the second line and tooltip',
              rows.map(r => [words(r.querySelector('.cb-mlabel')), r.getAttribute('aria-disabled') === 'true', words(r.querySelector('.cb-mdesc'))]),
              [['Edit', false, ''], ['Reword…', true, 'Posted to GitHub: only a draft not yet sent can be reworded'], ['Discard', false, ''], ['Open review', false, '']]);
            const rw = rows.find(r => words(r.querySelector('.cb-mlabel')) === 'Reword…'), was = JSON.stringify(CB.reviews.state(SPACE).comments.map(c => [c.id, c.status, c.body]));
            if (rw) rw.click();
            await sleep(150);
            check('w127j: a click on Reword… there does nothing', [JSON.stringify(CB.reviews.state(SPACE).comments.map(c => [c.id, c.status, c.body])) === was, !!q('.cb-review .cb-rw-head')], [true, false]);
            CB.menu.close();
            check('w127j: shut, its ⋯ says so', fold.getAttribute('aria-expanded'), 'false');
          }
        }
        check('w127j: at 466px, where the narrow bar fits, it stays narrow, Undo Revert on the bar', [...(await at(466)), rv.classList.contains('cb-rv-tight')], [true, true, true, true, false]);
        rv.style.width = rv.style.flex = '';
        await until(() => { dispatchEvent(new Event('resize')); return !rv.classList.contains('cb-rv-narrow'); }, 5000, 'the review tab wide again');
      }

      // ---- the review tab's menu
      // its menu at the caret (Shift+F10), as the keys open it
      t.editor().focus();
      document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'F10', code: 'F10', shiftKey: true, bubbles: true, cancelable: true }));
      await until(() => qa('.cb-menu .cb-mi').length > 0, 3000, 'the menu opens');
      const row = label => qa('.cb-menu .cb-mi').find(r => words(r.querySelector('.cb-mlabel')) === label);
      const said = r => (r ? [words(r.querySelector('.cb-mlabel')), r.classList.contains('disabled'), words(r.querySelector('.cb-mdesc')), r.title] : null);
      check('the menu keeps Undo revert and Reword reviewer drafts…, off, why their second line and their tooltip',
        [said(row('Undo revert')), said(row('Reword reviewer drafts…'))],
        [['Undo revert', true, 'Nothing reverted to undo', 'Nothing reverted to undo'], ['Reword reviewer drafts…', true, 'No reviewer agent drafts to reword', 'No reviewer agent drafts to reword']]);
      row('Undo revert').click();
      row('Reword reviewer drafts…').click();
      await sleep(150);
      check('a click on them does nothing: nothing saved, no dialog', [SAVES.length - saves, !!q('.cb-rw-dialog, .md-dialog, .cf-dialog')], [0, false]);
      CB.menu.close();

      // ---- the outdated comments: sent with round 1
      const strip = () => q('.cb-review .cb-rv-outdated');
      await until(() => !!strip(), 10000, 'the outdated line');
      strip().querySelector('.cb-rv-od-head').click();
      await until(() => strip().querySelectorAll('.cb-rv-od-row').length === 2, 5000, 'the outdated rows');
      const od = strip().querySelector('.cb-rv-od-row[data-id="o2"] [data-c="discard"]');
      check('an outdated comment sent with round 1 keeps Discard, off: resolve it instead', off(od), ['Discard', true, 'Sent with round 1: Resolve it instead']);
      {
        const probe = document.createElement('span');
        probe.style.color = 'var(--text-disabled)';
        od.parentNode.appendChild(probe);
        const cs = getComputedStyle(od), dim = getComputedStyle(probe).color;
        probe.remove();
        check('off, it reads as off: the disabled text colour, no fill, no pointer', [od.className, cs.color === dim, cs.backgroundColor, cs.cursor], [od.className, true, 'rgba(0, 0, 0, 0)', 'default']);
      }
      const was = JSON.stringify(CB.reviews.state(SPACE).comments.map(c => [c.id, c.status]));
      od.click();
      await sleep(150);
      check('a click on it discards nothing', JSON.stringify(CB.reviews.state(SPACE).comments.map(c => [c.id, c.status])), was);

      const card = id => q(`.cb-review .cb-cm[data-id="${id}"]`);
      await until(() => !!card('d1'), 10000, 'the draft\'s card');

      // ---- an edit of words not reworded: Show original off
      card('d1').querySelector('.cb-cm-head [data-c="edit"]').click();
      await until(() => !!q('.cb-review .cb-cm-edit [data-c="orig"]'), 5000, 'the edit box');
      check('editing words not reworded: Show original off, saying why', off(q('.cb-review .cb-cm-edit [data-c="orig"]')), ['Show original', true, 'These words were not reworded']);
      const orig = q('.cb-review .cb-cm-edit [data-c="orig"]');
      orig.click();
      await sleep(150);
      check('a click on it shows nothing: it still reads Show original, no original drawn', [words(orig), !!q('.cb-review .cb-cm-edit .cb-rw-orig:not(.hidden)')], ['Show original', false]);
      // ---- a change reverted: Undo Revert says it works while editing, and is on once editing
      await Promise.race([t.revert(0), sleep(3000)]);
      if (q('.cf-dialog')) q('.cf-dialog .cf-cancel').click();
      if (t.mode === 'edit') t.setMode('review');
      await until(() => undo.title !== 'Nothing reverted to undo', 5000, 'Undo Revert knows the revert');
      check('a change reverted, reviewing: Undo Revert off, saying it works while editing', [undo.disabled, undo.title], [true, 'Undo Revert works while editing']);
      t.setMode('edit');
      await until(() => !undo.disabled, 5000, 'Undo Revert on while editing');
      check('editing: Undo Revert on', [undo.disabled, undo.title], [false, 'Undo Revert: put the last reverted change back and save']);
      check('the page threw no error', ERRORS, []);
    } catch (err) { OUT.error = String((err && err.stack) || err); }
    if (!OUT.error) OUT.error = (window.ERRORS || []).join('\n') || null;
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT);
  });
})();
