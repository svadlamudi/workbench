'use strict';
// breakupleftcases.js: Break Up Changes on what is left after a making that stopped with groups made,
// run in breakupleft.html (run.mjs: as it is, then 412 and 380 wide). The making's ended dialog offers
// Break up what is left as its action (Done quiet beside it), only when its result says groups were
// made (rest). The dialog then reads what is left (GET …?after=<it>): one quiet line at the top says
// what is made already, the mode is the making's and the other one off with why, the files a made
// group holds part of never move whole, and only the lines still free of a change are there; Suggest
// groups and Create send after, Create the new pieces only. Break up changes on the workspace opens
// on what is left by itself while its newest making is such a one; Break up all the changes opens the
// whole workspace. A suggestion of what is left comes back to it, from the bell too, and not to the
// whole form. A making unknown or not kept: why, Create off, Open stack and Break up all the changes.
// It writes {cases: [{label, ok, got, want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label: (NARROW ? `${NARROW}: ` : '') + label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(50); } return true; }
  const ERRORS = [];
  addEventListener('error', e => ERRORS.push(String(e.message)));
  const { SPACE, ROOT } = STACK;
  const dlg = () => document.querySelector('.modal.bk-dialog');
  const q = s => dlg() && dlg().querySelector(s);
  const qa = s => (dlg() ? [...dlg().querySelectorAll(s)] : []);
  const btn = words => qa('button').find(b => b.textContent.trim() === words);
  const btns = () => qa('.row-btns button').map(b => b.textContent);
  const files = () => qa('.bk-bucket[data-to="-1"] .bk-file').map(f => f.dataset.path);
  const leftLine = () => ((q('.bk-leftline .dn-hint') || {}).textContent || '');
  const modes = () => qa('.bk-modes [data-mode]').map(b => [b.dataset.mode, b.getAttribute('aria-checked'), b.disabled]);
  const gets = () => CALLS.filter(c => c.startsWith('GET /api/stacks/breakup?'));
  const posts = path => BREAKUP.calls.filter(c => c[0] === path).map(c => c[1]);
  const footWhy = () => ((q('.wm-ft .wm-fl') || {}).textContent || '');
  // countWords is a row's count of changes and what of it is made
  const countWords = path => qa(`.bk-file[data-path="${path}"] .bk-count-of, .bk-file[data-path="${path}"] .bk-made`).map(e => e.textContent).join(' ');
  // madeWhole says, of each row a made group holds part of, whether its made words show whole: within
  // its path and short of its lines' numbers
  const madeWhole = () => qa('.bk-file').filter(r => r.textContent.includes('some made in')).map(r => {
    const w = document.createTreeWalker(r, NodeFilter.SHOW_TEXT);
    let n = w.nextNode();
    while (n && !n.data.includes('some made in')) n = w.nextNode();
    const range = document.createRange();
    range.selectNodeContents(n);
    const t = range.getBoundingClientRect(), box = r.querySelector('.bk-path').getBoundingClientRect(), num = r.querySelector('.bk-n').getBoundingClientRect();
    return [r.dataset.path, t.right <= box.right + 0.5 && t.right <= num.left + 0.5];
  });
  const closeDlg = async () => { if (!dlg()) return; dlg().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await until(() => !dlg()); };
  let made = 0;
  // stopped starts a making of the space and ends it stopped, with G11 made (rest) or none
  async function stopped(rest) {
    const d = await (await JOBSRV.start({ ws: SPACE }, { name: 'breakup.create', key: 'ACME-12', text: 'Making 2 groups', place: { view: 'stack', ref: ROOT }, stop: true,
      go: { label: 'Open stack', view: 'workspace', args: { path: SPACE, pane: 'stacks' } } })).json();
    const id = d.job.id;
    JOBSRV.parts(id, [{ key: 'G11', text: 'Add the token cache', state: rest ? 'done' : 'queued' }, { key: 'G12', text: 'Use the cache in the UI', state: 'queued' }], rest ? 1 : 0);
    JOBSRV.end(id, { state: 'stopped', text: `Stopped: made ${rest ? 1 : 0} of 2 groups`, also: rest ? 'G11 is made already: break up what is left anew' : '',
      result: { key: 'ACME-12', root: ROOT, mode: 'stacked', notes: [], warnings: [], groups: rest ? [{ id: 'G11' }] : [], ...(rest ? { rest: true } : {}) } });
    // the page's clock stands still; the workspace's makings, one at a time, start apart
    Object.assign(JOBSRV.rec(id), { at: JOBSRV.rec(id).at + 1000 * ++made, can: { stop: false, retry: false } });
    await CB.activity.refresh();
    return id;
  }
  addEventListener('DOMContentLoaded', async () => {
    try {
      await until(() => window.READY && wbprofile.isLoaded() && (wbprofile.get().dirs || {}).spaces === '/home/me/ws');
      await until(() => CB.activity && CB.jobs && CB.breakup);

      // a making stopped before it made a group: no what is left, Done its action
      const none = await stopped(false);
      CB.activity.open(none);
      await until(() => dlg() && dlg().dataset.state === 'stopped');
      check('a making stopped with no group made: Done, no Break up what is left', btns().filter(b => b !== 'Open stack'), ['Done']);
      btn('Done').click();
      await until(() => !dlg());

      // one stopped with G11 made: Break up what is left is its action, Done quiet beside it
      const job = await stopped(true);
      BREAKUP.left[job] = BREAKUP.leftOf(job);
      CB.activity.open(job);
      await until(() => dlg() && dlg().dataset.state === 'stopped');
      check('stopped with G11 made: Break up what is left is the action, Done quiet, Open stack kept',
        [btns(), (q('.row-btns .btn.ok') || {}).textContent, document.activeElement && document.activeElement.textContent, !!q('.row-btns [data-act="done"].cancel')],
        [['Open stack', 'Done', 'Break up what is left'], 'Break up what is left', 'Break up what is left', true]);
      btn('Break up what is left').click();
      await until(() => dlg() && !dlg().dataset.job && q('.bk-buckets'));
      check('it opens on what is left: read after the making', [gets().pop(), dlg().dataset.after], ['GET /api/stacks/breakup?' + new URLSearchParams({ ws: SPACE, after: job }), job]);
      check('one quiet line at the top says what is made already', [leftLine(), !!btn('Break up all the changes'), q('.bk-leftline').compareDocumentPosition(q('.bk-modes')) & Node.DOCUMENT_POSITION_FOLLOWING ? 'above the mode' : 'below'],
        ['G11 is made already · breaking up what is left', true, 'above the mode']);
      check('w133c: that line shows its tooltip in the app popover', await tipEach('.bk-leftline .dn-hint'), [true, []]);
      check('the mode is the making\'s, the other off with why', [modes(), q('.bk-mode-hint').textContent, q('[data-mode="separate"]').title],
        [[['stacked', 'true', false], ['separate', 'false', true]], 'G11 was made stacked: what is left breaks up stacked too', 'G11 was made stacked: what is left breaks up stacked too']);
      q('[data-mode="separate"]').click();
      await sleep(50);
      check('a click on the mode that is off changes nothing', modes()[0], ['stacked', 'true', false]);
      check('only what is left is there: the file G11 took whole is not', files(), ['api/cache.go', 'api/store.go', 'web/ui.js', 'web/old.js']);
      check('a file G11 holds part of says so, and moves change by change', [countWords('api/cache.go'), countWords('api/store.go')], ['1 of 1 change · some made in G11', '1 of 1 change · some made in G11']);
      check('the made words are whole at every width, the count giving way first', madeWhole(), [['api/cache.go', true], ['api/store.go', true]]);
      if (window.NARROWGUARD) check('no button of what is left is cut off', NARROWGUARD.cut(dlg()), []);

      // the whole workspace's Break up changes opens on what is left by itself while it is the newest
      await closeDlg();
      CB.breakup.open();
      await until(() => dlg() && q('.bk-buckets'));
      check('Break up changes on the workspace opens on what is left by itself', [dlg().dataset.after, leftLine()], [job, 'G11 is made already · breaking up what is left']);

      // Suggest groups asks of what is left; the suggestion comes back there, not to the whole form
      BREAKUP.hold = false;
      btn('Suggest groups').click();
      await until(() => posts('/api/stacks/breakup/propose').length && q('.bk-bucket[data-to="0"]'));
      check('Suggest groups asks of what is left', posts('/api/stacks/breakup/propose').pop().after, job);
      check('its groups hold only what is left: the file G11 took whole dropped', qa('.bk-bucket[data-to="0"] .bk-file').map(f => f.dataset.path), ['api/cache.go']);
      check('stacked, its first group starts on G11 in the repo G11 holds, as the server makes it', qa('.bk-bucket[data-to="0"] .bk-on').map(e => e.textContent), ['api ← G11']);
      const sug = (CB.activity.all().filter(r => r.job && r.job.name === 'breakup.propose').sort((a, b) => (b.at || 0) - (a.at || 0))[0] || {}).id;
      await closeDlg();
      CB.breakup.open(SPACE, { whole: true });
      await until(() => dlg() && q('.bk-buckets'));
      check('the whole form does not take the suggestion of what is left', [dlg().dataset.after || '', qa('.bk-bucket').length, files().includes('api/cache_test.go'), modes().map(x => x[2])], ['', 1, true, [false, false]]);
      await closeDlg();
      CB.activity.open(sug);
      await until(() => dlg() && q('.bk-buckets'));
      check('brought back from the bell, the suggestion opens on what is left, its groups there', [dlg().dataset.after, qa('.bk-bucket[data-to="0"] .bk-file').map(f => f.dataset.path)], [job, ['api/cache.go']]);
      await closeDlg();

      // Create sends after and the new pieces only: the suggestion's groups, taken up again, and a new
      // one; a file G11 holds part of by its changes, the free lines of a change as a range, never whole
      CB.breakup.open(SPACE, { after: job });
      await until(() => dlg() && q('.bk-bucket[data-to="1"]'));
      check('opened on what is left again, it takes up the suggestion of it', [qa('.bk-bucket').length, files()], [3, ['api/store.go']]);
      q('.bk-bucket[data-to="-1"] [data-act="selbucket"]').click();
      await sleep(50);
      q('[data-act="newpiece"]').click();
      await until(() => q('.bk-bucket[data-to="2"] .bk-title'));
      const title = q('.bk-bucket[data-to="2"] .bk-title');
      title.value = 'Use the cache';
      title.dispatchEvent(new Event('input', { bubbles: true }));
      await sleep(300);
      q('.row-btns .btn.ok').click();
      await until(() => dlg() && dlg().dataset.state === 'done');
      const sent = posts('/api/stacks/breakup').filter(b => !b.dry).pop() || {};
      check('Create sends after and the new pieces only, by change where G11 holds part', [sent.after, sent.mode, sent.pieces],
        [job, 'stacked', [{ title: 'Add the token cache', files: [], hunks: { 'api/cache.go': ['h9c0ffee123:21-40'] } }, { title: 'Use the cache in the UI', files: ['web/ui.js', 'web/old.js'] },
          { title: 'Use the cache', files: [], hunks: { 'api/store.go': ['h3c4d5e6f70'] } }]]);
      check('the groups it makes go on from G12', qa('.jb-part').map(x => (x.querySelector('.jb-name') || {}).textContent), ['G12', 'G13', 'G14']);
      btn('Done').click();
      await until(() => !dlg());
      CB.breakup.open();
      await until(() => dlg() && q('.bk-buckets'));
      check('the newest making done, Break up changes opens on the whole workspace', [dlg().dataset.after || '', leftLine()], ['', '']);
      await closeDlg();

      // what is left refused: why, Create off with it, the stack and the whole workspace on offer
      const gone = await stopped(true);
      BREAKUP.left[gone] = { status: 409, body: { error: `${gone} made no group: break up the workspace anew` } };
      CB.breakup.open(SPACE, { after: gone });
      await until(() => dlg() && q('.bk-load-err'));
      check('a making refused: why in words, Create off with it, Open stack and Break up all the changes',
        [q('.bk-load-err').textContent, q('.row-btns .btn.ok').disabled, footWhy(), qa('.bk-left-ways button').map(b => b.textContent)],
        ['That making made no group: break up the workspace anew', true, 'What is left cannot be told', ['Open stack', 'Break up all the changes']]);
      await closeDlg();
      CB.breakup.open(SPACE, { after: 'job-nobody' });
      await until(() => dlg() && q('.bk-load-err'));
      check('a making Workbench no longer knows: what to do', q('.bk-load-err').textContent, 'The groups made are no longer known here; break up anew only after taking them off the stack.');
      if (window.NARROWGUARD) check('no button of the refusal is cut off', NARROWGUARD.cut(dlg()), []);
      btn('Break up all the changes').click();
      await until(() => dlg() && q('.bk-buckets'));
      check('Break up all the changes opens the whole workspace', [dlg().dataset.after || '', files().length, leftLine()], ['', 5, '']);
      await closeDlg();
      // in the dialog that made them: Create, stopped after its first group, then Break up what is
      // left there; the form's own clicks stay off the making's buttons
      CB.breakup.open(SPACE, { whole: true });
      await until(() => dlg() && q('.bk-bucket[data-to="-1"] [data-act="selbucket"]'));
      q('.bk-bucket[data-to="-1"] [data-act="selbucket"]').click();
      await sleep(50);
      q('[data-act="newpiece"]').click();
      await until(() => q('.bk-bucket[data-to="0"] .bk-title'));
      q('.bk-bucket[data-to="0"] .bk-file').click();
      await sleep(50);
      q('[data-act="newpiece"]').click();
      await until(() => q('.bk-bucket[data-to="1"] .bk-title'));
      for (const [i, t] of [[0, 'The rest'], [1, 'First']]) { const el = q(`.bk-bucket[data-to="${i}"] .bk-title`); el.value = t; el.dispatchEvent(new Event('input', { bubbles: true })); }
      await sleep(300);
      BREAKUP.makeHold = true;
      q('.row-btns .btn.ok').click();
      await until(() => dlg() && dlg().dataset.state === 'running');
      q('.ld-cancel').click();
      await sleep(50);
      BREAKUP.made('stopped');
      await until(() => dlg().dataset.state === 'stopped');
      BREAKUP.makeHold = false;
      const here = dlg().dataset.job, shown = dlg();
      BREAKUP.left[here] = BREAKUP.leftOf(here);
      const threw = ERRORS.length;
      btn('Break up what is left').click();
      await until(() => dlg() && dlg() !== shown && q('.bk-buckets'));
      check('Break up what is left from the dialog that made them opens what is left, nothing thrown', [dlg().dataset.after, ERRORS.slice(threw)], [here, []]);
      await closeDlg();
      check('the page threw no error', ERRORS, []);
    } catch (err) { OUT.error = String((err && err.stack) || err); }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT, null, 1);
  });
})();
