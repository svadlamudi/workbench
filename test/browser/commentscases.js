'use strict';
// commentscases.js: the browser test of the Changes view's Comments chip, run in comments.html
// (run.mjs). The chip counts the changed files with open comments, a resolved one counting for
// none; each file row has its count; a click shows those files alone, pressed, kept for a reload;
// a file opens at its first comment; Esc in the list shows every file again; the GitHub threads
// the PRs tab read count too, on a badge of their own, and such a file opens at its thread's card;
// the palette's Show Only Files with Comments toggles the same filter; with every comment resolved
// the chip goes and the list shows every file. It writes {cases: [{label, ok, got, want}], error}
// into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) return false; await sleep(50); } return true; }
  const q = s => document.querySelector(s);
  const qa = s => [...document.querySelectorAll(s)];
  const words = el => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
  const chip = () => q('#viewChanges .cv-chip');
  const fileRows = () => qa('#cvList .cv-file .tn').map(words);
  const repoRows = () => qa('#cvList .cv-repo .tn').map(words);
  const row = name => q(`#cvList .cv-file[data-path$="/${name}"]`);
  const badges = name => [...row(name).querySelectorAll('.cv-cmt')].map(b => [b.className, words(b)]);
  const stored = () => JSON.parse(localStorage.getItem('cb.commentsOnly.acme-12'));
  const esc = () => q('#cvList').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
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
      check('the chip counts the files with open comments', [chip().classList.contains('hidden'), words(chip()), chip().getAttribute('aria-pressed'), chip().title],
        [false, 'Comments 1', 'false', 'Show only the 1 file with open comments (drafts, sent and outdated ones, not resolved)']);
      check('a file row has its open comments\' count, a draft among them; a resolved one counts for none', [badges('store.go'), badges('backoff.go')], [[['cv-cmt draft', '2']], []]);

      chip().click();
      await until(() => fileRows().length === 1);
      check('pressed, the list shows those files alone, under their repo', [fileRows(), repoRows(), chip().getAttribute('aria-pressed'), chip().classList.contains('on')], [['store.go'], ['api'], 'true', true]);
      check('its title says how to show every file again', chip().title, 'Showing only the 1 file with open comments (drafts, sent and outdated ones, not resolved): click, or Esc in the list, to show every file');
      check('the filter is kept for a reload, by project', stored(), true);

      row('store.go').click();
      await until(() => lineAt('api/store.go') === 7, 30000);
      check('a file opens in its review tab at its first comment, the draft on line 7', lineAt('api/store.go'), 7);

      q('#cvList').focus();
      esc();
      await until(() => fileRows().length === 4);
      check('Esc in the list shows every file again', [fileRows().length, chip().getAttribute('aria-pressed'), stored()], [4, 'false', false]);

      await CB.prs.feedback();
      await until(() => words(chip()) === 'Comments 2');
      check('the PRs tab\'s feedback read, its unresolved threads count too', [words(chip()), chip().title],
        ['Comments 2', 'Show only the 2 files with open comments (drafts, sent and outdated ones, not resolved; unresolved GitHub threads too)']);
      check('a file with a GitHub thread has a badge of its own; a resolved thread counts for none', [badges('app.js'), badges('util.go')], [[['cv-cmt gh', '1']], []]);

      const cmd = CB.palette.commands().find(c => c.id === 'changes.comments');
      check('the palette offers Show Only Files with Comments', [!!cmd && cmd.when({ origin: 'editor', place: 'editor', dashboard: false }), CB.palette.row('changes.comments', { origin: 'editor', place: 'editor' }).title],
        [true, 'Show Only Files with Comments']);
      cmd.run();
      await until(() => fileRows().length === 2);
      check('it shows the files with comments alone, as the chip does', [fileRows(), repoRows(), chip().getAttribute('aria-pressed')], [['store.go', 'app.js'], ['api', 'web'], 'true']);
      check('then it offers to show every file', CB.palette.row('changes.comments', { origin: 'editor', place: 'editor' }).title, 'Show Every Changed File');

      row('app.js').click();
      await until(() => !!q('.cb-gh-float'), 30000);
      check('a file with only a GitHub thread opens at it, its card shown', words(q('.cb-gh-float')).includes('Use the shared client here.'), true);

      for (const c of REVIEW.comments) c.status = 'resolved';
      COMMENTS.feedback.prs[0].items.forEach(it => { it.resolved = true; });
      await CB.reviews.load(SPACE, { maxAge: 0 });
      await CB.prs.feedback();
      await until(() => chip().classList.contains('hidden') && fileRows().length === 4);
      check('with every comment resolved the chip goes and the list shows every file', [chip().classList.contains('hidden'), fileRows().length], [true, 4]);
      check('the page threw no error', ERRORS, []);
    } catch (err) { OUT.error = String((err && err.stack) || err); }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT, null, 1);
  });
})();
