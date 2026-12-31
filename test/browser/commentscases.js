'use strict';
// commentscases.js: the browser test of the Changes pane's Commented chip, run in comments.html
// (run.mjs). The chip counts the changed files with open comments, a resolved one counting for
// none; each file row has its count; a click shows those files alone, pressed, kept for a reload;
// a click opens a file's diff at its first comment, no comment text in the pane (D44); Esc shows
// every file again; the GitHub threads the PRs tab read count too, and such a file opens
// at its thread's card; the palette's Show only files with comments toggles the same filter; with
// every comment resolved the chip counts none and the list shows every file. It writes {cases:
// [{label, ok, got, want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(50); } return true; }
  const q = s => document.querySelector(s);
  const qa = s => [...document.querySelectorAll(s)];
  const words = el => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
  // a view marked to draw draws on the next frame (CB.draws): a read after a step draws it first
  const settleDraws = () => { if (window.CB && CB.draws) CB.draws.flush(); };
  // floatShown is the GitHub thread's card once it is drawn and the same card on two frames running, a
  // redraw or an editor reused for the file having replaced it no more; null if it never settles. It
  // counts frames, not timers: prs.js floats a card on the frame after its line shows (goTo's
  // requestAnimationFrame), and a frame is a 16ms timer in these runs (frameshim.js).
  const frame = () => new Promise(r => requestAnimationFrame(() => r()));
  async function floatShown(frames = 600) {
    let last = null;
    for (let i = 0; i < frames; i++) {
      await frame();
      settleDraws();
      const f = q('.cb-gh-float');
      if (f && f === last && f.isConnected) return f;
      last = f;
    }
    check(`the GitHub card settled within ${frames} frames`, 'not settled', 'settled');
    return null;
  }
  const chip = () => q('#viewChanges .pa-bar > [data-cv-fc="commented"]');
  const chipText = () => [chip().firstChild.textContent, words(chip().querySelector('em'))];
  const fileRows = () => qa('#cvList .cvp-file .cvp-n').map(words);
  const repoRows = () => qa('#cvList .cvp-repo .cvp-rn').map(words);
  const row = name => q(`#cvList .cvp-file[data-path$="/${name}"]`);
  const badges = name => [...row(name).querySelectorAll('.tp-cr .pa-cmt')].map(b => words(b));
  const press = name => row(name).querySelector('.tp-cr').click();
  const stored = () => JSON.parse(localStorage.getItem('cb.changesChip.acme-12'));
  const esc = () => (q('#cvList .pa-row .tp-cr') || q('#cvList')).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
  // lineAt is the line the cursor of the working file's editor of a path is on in a review tab
  const lineAt = rel => {
    const ed = monaco.editor.getEditors().find(e => e.getModel() && e.getModel().uri.scheme !== 'cb-base' && e.getModel().uri.path.endsWith('/' + rel) && e.getPosition());
    return ed ? ed.getPosition().lineNumber : 0;
  };
  addEventListener('DOMContentLoaded', async () => {
    try {
      const { SPACE } = COMMENTS;
      await until(() => READY && S.pid === 'acme-12' && !!CB.reviews.state(SPACE) && fileRows().length === 4);
      check('the list shows every changed file', fileRows(), ['backoff.go', 'store.go', 'util.go', 'app.js']);
      check('the chip counts the files with open comments', [chipText(), chip().getAttribute('aria-pressed'), chip().title], [['Commented', '1'], 'false', 'Files with open comments']);
      check('a file row has its open comments\' count in grey, its title naming the draft among them; a resolved one counts for none',
        [badges('store.go'), row('store.go').querySelector('.tp-cr').title.split('\n').pop(), badges('backoff.go')], [['2'], '2 open comments, 1 not sent yet', []]);

      chip().click();
      await until(() => fileRows().length === 1);
      check('pressed, the list shows those files alone, under their repo', [fileRows(), repoRows(), chip().getAttribute('aria-pressed')], [['store.go'], ['api'], 'true']);
      check('the filter is kept for a reload, by project', stored(), 'commented');

      press('store.go');
      await until(() => lineAt('api/store.go') === 7, 30000);
      check('one click opens the file in its review tab at its first comment, the draft on line 7; the pane shows no comment text or row open in place', [lineAt('api/store.go'), qa('#cvPane .cvp-cm, #cvPane .tp-crx, #cvPane .pa-row[data-open], #cvPane .pa-detail, #cvPane .pa-ctx').length], [7, 0]);

      row('store.go').querySelector('.tp-cr').focus();
      esc();
      await until(() => fileRows().length === 4);
      check('Esc shows every file', [fileRows().length, chip().getAttribute('aria-pressed'), stored()], [4, 'false', 'all']);

      await CB.prs.feedback();
      // the chip and the rows draw apart: wait for app.js's row to count its thread too
      await until(() => { settleDraws(); return chipText()[1] === '2' && !!row('app.js') && badges('app.js').length > 0; });
      check('the PRs tab\'s feedback read, its unresolved threads count too', chipText(), ['Commented', '2']);
      check('a file with a GitHub thread counts it, its title saying where; a resolved thread counts for none', [badges('app.js'), row('app.js').querySelector('.tp-cr').title.split('\n').pop(), badges('util.go')], [['1'], '1 unresolved on GitHub', []]);

      const cmd = CB.palette.commands().find(c => c.id === 'changes.comments');
      check('the palette offers Show only files with comments', [!!cmd && cmd.when({ origin: 'editor', place: 'editor', dashboard: false }), CB.palette.row('changes.comments', { origin: 'editor', place: 'editor' }).title],
        [true, 'Show only files with comments']);
      cmd.run();
      await until(() => fileRows().length === 2);
      check('it shows the files with comments alone, as the chip does', [fileRows(), repoRows(), chip().getAttribute('aria-pressed')], [['store.go', 'app.js'], ['api', 'web'], 'true']);
      check('then it offers to show every file', CB.palette.row('changes.comments', { origin: 'editor', place: 'editor' }).title, 'Show every changed file');

      press('app.js');
      const opened = await floatShown(1800);
      check('one click on a file with only a GitHub thread opens at it, its card shown', words(opened).includes('Use the shared client here.'), true);
      {
        // Z6-03: a card keeps to its editor, whatever its width; the PRs pane's own row opens the line
        // with no card over it, the row showing the thread and its actions
        CB.reviews.closeFloat();
        CB.panes.show('prs', 'test');
        CB.prs.tab('feedback');
        want.right = 640; layoutSizes('right'); dispatchEvent(new Event('resize'));
        await sleep(400);
        await CB.prs.open('PRRT_app');
        await sleep(300);
        const card = await floatShown();
        const ed = CB.groups.editorFor(SPACE + '/web/app.js'), er = ed.getDomNode().getBoundingClientRect(), cr = card && card.getBoundingClientRect();
        check('a GitHub thread\'s card keeps inside its editor, never over the pane beside it (Z6-03)', [Math.round(er.width) < 600, !!cr && cr.right <= er.right + 1, !!cr && cr.left >= er.left - 1], [true, true, true]);
        CB.reviews.closeFloat();
        await until(() => !!q('.pp-fb-row[data-id="PRRT_app"] .tp-cr'), 10000);
        if (q('.pp-fb-row[data-id="PRRT_app"][data-open]')) q('.pp-fb-row[data-id="PRRT_app"] .tp-cr').click();
        // the row closed is drawn on the next frame: the click below must find it closed, or it closes it
        await until(() => { settleDraws(); return !!q('.pp-fb-row[data-id="PRRT_app"] .tp-cr') && !q('.pp-fb-row[data-id="PRRT_app"][data-open]'); }, 10000);
        ed.setPosition({ lineNumber: 1, column: 1 });
        const floatWas = CB.reviews.float, floated = []; CB.reviews.float = (...a) => { floated.push(a[2] && a[2].className); return floatWas(...a); };
        const revealWas = CB.pane.reveal, reveals = []; CB.pane.reveal = (...a) => { const p = revealWas(...a); reveals.push(p); return p; };
        q('.pp-fb-row[data-id="PRRT_app"] .tp-cr').click();
        await until(() => !!q('.pp-fb-row[data-id="PRRT_app"][data-open]') && ed.getPosition().lineNumber > 1 && reveals.length > 0, 10000);
        CB.pane.reveal = revealWas;
        // prs.js floats a card on the frame after its line shows: the reveal settled, a frame after it
        await Promise.all(reveals.map(p => Promise.resolve(p).catch(() => {})));
        await frame(); await frame();
        CB.reviews.float = floatWas;
        check('the PRs pane\'s row opens its thread\'s line in the editor with no card floated over it (Z6-03)', [floated, !!q('.cb-gh-float'), ed.getPosition().lineNumber === CB.decor.commentLine(ed, prsutil.LAYER, 'PRRT_app') + 1], [[], false, true]);
        want.right = 0; layoutSizes('right');
      }

      for (const c of REVIEW.comments) c.status = 'resolved';
      COMMENTS.feedback.prs[0].items.forEach(it => { it.resolved = true; });
      // the chip counts the review's open comments and the PRs tab's threads: wait until both read
      // every comment resolved, not on a clock. A read already on its way (Get feedback skips while
      // one is) can answer with the comments as they were, so read again until they are as now.
      const readResolved = () => (CB.reviews.state(SPACE) || { comments: [{}] }).comments.every(c => c.status === 'resolved') && CB.prs.threads().size === 0;
      for (let i = 0; i < 40 && !readResolved(); i++) {
        await CB.reviews.load(SPACE, { maxAge: 0 });
        await CB.prs.feedback();
        if (!readResolved()) await sleep(100);
      }
      await until(() => chipText()[1] === '' && fileRows().length === 4);
      check('with every comment resolved the chip counts none and the list shows every file', [chipText(), chip().getAttribute('aria-pressed'), fileRows().length], [['Commented', ''], 'false', 4]);
      check('w133c: every titled element shown at the end shows its tooltip in the app popover', await tipSweep(document), []);
      check('the page threw no error', ERRORS, []);
    } catch (err) { OUT.error = String((err && err.stack) || err); }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT, null, 1);
  });
})();
