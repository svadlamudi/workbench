'use strict';
// spaceopencases.js: the browser tests of the space and task dialogs as jobs, run in spaceopen.html
// (run.mjs). The main space's dialog posts its open as a job on Start, and the dialog becomes the
// job's view (bg-work 3.1): its title with the space, the line's Stop off, "Can't stop" (a worktree is never cut halfway; w127b), "It keeps
// going if you leave." and Run in background alone, focused, the form gone. Esc sends it to the
// background, nothing opened; the bell's Open brings it back as it stands. Ending while it shows, what
// it made takes the line's place, in no toast, its record seen, with Open workspace and Done, nothing
// opened by itself; Open shows the space. A refusal (409) stays in the form. The review dialog's
// Run reviewer goes with the job, whose Open shows the space with the reviewer's terminal. A PR
// space's failure says why with Close and Try again, Enter at once running nothing. Work on task
// posts its start as a job: the same view, today's list loaded again once it ends, Open showing the
// task space with its agent asked the instructions; a task with work already shows that work, as
// before. It writes {cases: [{label, ok, got, want}], error, passed} into #out.
(async () => {
  const OUT = { cases: [] };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  class Stop extends Error {}
  async function until(fn, ms = 8000, label) {
    const t0 = performance.now();
    while (!fn()) {
      if (performance.now() - t0 > ms) { check(`a wait timed out after ${ms}ms: ${typeof label === 'function' ? label() : label || String(fn).replace(/\s+/g, ' ').slice(0, 160)}`, 'timed out', 'true'); throw new Stop(); }
      await sleep(20);
    }
    return true;
  }
  async function part(name, fn) {
    try { await fn(); } catch (err) { if (!(err instanceof Stop)) check(`${name}: no error`, String(err && err.stack || err).slice(0, 300), ''); }
    for (const m of document.querySelectorAll('.modal')) m.remove();
    $('#modalBack').classList.add('hidden');
  }
  const words = el => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
  const dialog = () => document.querySelector('.modal.as-dialog, .modal.tw-dialog');
  const title = m => words(m.querySelector('h2'));
  const jline = m => words(m.querySelector('.jb-line .ld-t'));
  const jend = m => words(m.querySelector('.jb-t'));
  const foot = m => [...m.querySelectorAll('.row-btns .btn')].map(words);
  const focused = m => document.activeElement === m.querySelector('.row-btns .btn.ok');
  const press = (key, el) => el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  const refresh = () => CB.activity.refresh();
  const S = JOBSRV;
  const lastPost = () => S.posts[S.posts.length - 1];
  const opened = () => OPENED.map(x => [...x]);

  try {
    let job;
    await part('Open main workspace starts its job', async () => {
      CB.askSpace.openMain();
      await until(() => dialog() && dialog().querySelectorAll('.as-repos input').length === 2, 8000, 'the clones listed');
      dialog().querySelector('.btn.ok').click();
      await until(() => dialog().dataset.job);
      const m = dialog();
      job = m.dataset.job;
      check('Start posts the open as a job', lastPost(), { kind: 'main', repos: ['api', 'web'], job: true });
      check('the dialog is the job\'s view: its title, the line\'s Stop off, "Can\'t stop", the keep hint, Run in background focused, the form gone', [title(m), jline(m), (b => b && [b.disabled, b.textContent])(m.querySelector('.jb-line .ld-cancel')),
        words(m.querySelector('.jb-keep')), foot(m), focused(m), !!m.querySelector('.as-repos'), !!m.querySelector('.as-status')],
      ['Open workspace · main', 'Making the main workspace', [true, 'Can\'t stop'], 'Usually a minute or so. It keeps going if you leave.', ['Run in background'], true, false, false]);
      S.step(job, 'fetching origin/main');
      refresh();
      await until(() => /fetching origin\/main/.test(jline(m)));
      check('the line shows its step', jline(m), 'Making the main workspace · fetching origin/main');
      press('Escape', m);
      check('Esc sends it to the background: the dialog gone, nothing opened', [!!dialog(), S.rec(job).state, opened()], [false, 'running', []]);
      CB.activity.open(job);
      await until(() => dialog() && dialog().dataset.job === job);
      check('the bell\'s Open brings it back as it stands, Run in background focused', [title(dialog()), jline(dialog()), foot(dialog()), focused(dialog())],
        ['Open workspace · main', 'Making the main workspace · fetching origin/main', ['Run in background'], true]);
      const path = '/home/you/ws/main';
      SPACES.push(path);
      S.end(job, { text: 'Made the main workspace: 2 worktrees', go: { label: 'Open workspace', view: 'workspace', args: { path } },
        result: { kind: 'main', path, new: true, results: [{ name: 'api', path: path + '/api', outcome: 'created' }, { name: 'web', path: path + '/web', outcome: 'created' }] } });
      refresh();
      await until(() => dialog().dataset.state === 'done' && S.rec(job).seen);
      check('ended while it shows: what it made, Open workspace and Done, Done focused, its record seen, no toast, nothing opened',
        [jend(dialog()), foot(dialog()), focused(dialog()), S.rec(job).seen, [...TOASTS], opened()],
        ['Made the main workspace: 2 worktrees', ['Open workspace', 'Done'], true, true, [], []]);
      dialog().querySelector('[data-act="open"]').click();
      await until(() => OPENED.length);
      check('Open shows the space, a new one with its chat, as a start did, and closes the dialog', [opened(), !!dialog()], [[['workspace', path], ['chat', path, '']], false]);
    });

    await part('a refusal stays in the form', async () => {
      S.refuse = 'main is busy: cleaning up the main workspace';
      CB.askSpace.openMain();
      await until(() => dialog() && dialog().querySelectorAll('.as-repos input').length === 2);
      dialog().querySelector('.btn.ok').click();
      await until(() => words(dialog().querySelector('.err')));
      check('the refusal is said in the form, which stays as it was', [words(dialog().querySelector('.err')), foot(dialog()), dialog().querySelectorAll('.as-repos input').length, !!dialog().dataset.job],
        ['main is busy: cleaning up the main workspace', ['Cancel', 'Start'], 2, false]);
      S.refuse = null;
    });

    await part('the review dialog runs its reviewer with the job', async () => {
      OPENED.length = 0;
      CB.askSpace.openReview({ key: 'PROJ-7', urls: ['https://github.com/acme/web/pull/3'] });
      await until(() => dialog() && dialog().querySelector('.as-review-run'));
      dialog().querySelector('.btn.ok').click();
      await until(() => dialog().dataset.job);
      const id = dialog().dataset.job;
      check('Start posts the review space with Run reviewer and the terminal\'s size', lastPost(),
        { kind: 'review', key: 'PROJ-7', urls: ['https://github.com/acme/web/pull/3'], run: true, cols: 120, rows: 32, job: true });
      const path = '/home/you/ws/review-proj-7';
      SPACES.push(path);
      S.end(id, { text: 'Made review-proj-7: 1 worktree, its reviewer running', go: { label: 'Open workspace', view: 'workspace', args: { path, terminal: 'review-proj-7-1' } },
        result: { kind: 'review', key: 'PROJ-7', path, new: true, results: [{ name: 'web-pr-3', path: path + '/web-pr-3', outcome: 'created' }] } });
      refresh();
      await until(() => dialog().dataset.state === 'done');
      check('done: nothing opened by itself', [jend(dialog()), opened()], ['Made review-proj-7: 1 worktree, its reviewer running', []]);
      press('o', dialog());
      await until(() => OPENED.length === 2);
      check('O shows the space, then the reviewer\'s terminal in it', opened(), [['workspace', path], ['terminal', 'review-proj-7-1', path]]);
    });

    await part('a PR space\'s failure', async () => {
      CB.askSpace.openPR('https://github.com/acme/web/pull/67');
      await until(() => dialog() && !dialog().querySelector('.as-facts').classList.contains('hidden'));
      dialog().querySelector('.btn.ok').click();
      await until(() => dialog().dataset.job);
      const m = dialog(), id = m.dataset.job;
      check('Start posts the PR\'s space as a job', [lastPost(), title(m)], [{ kind: 'pr', url: 'https://github.com/acme/web/pull/67', job: true }, 'Open PR workspace · web-pr-67']);
      check('a new job says nothing of joining', !!m.querySelector('.as-joined'), false);
      const posts = S.posts.length;
      CB.askSpace.openPR('https://github.com/acme/web/pull/67');
      await until(() => dialog() && !dialog().querySelector('.as-facts').classList.contains('hidden'));
      dialog().querySelector('.btn.ok').click();
      await until(() => dialog().dataset.job);
      check('the same PR asked again joins its job, and says so', [dialog().dataset.job, S.posts.length - posts, words(dialog().querySelector('.as-joined'))],
        [id, 1, 'It was running already: this is that run, not a second one.']);
      S.end(id, { state: 'failed', text: 'Not made: gh cannot read web#67' });
      refresh();
      await until(() => dialog().dataset.state === 'failed');
      press('Enter', dialog());
      check('failed: why, Close and Try again; Enter at once runs nothing', [jend(dialog()), foot(dialog()), S.acts.filter(a => a.endsWith('/retry')).length], ['Not made: gh cannot read web#67', ['Close', 'Try again'], 0]);
    });

    await part('Work on task starts its job', async () => {
      OPENED.length = 0;
      const was = TODAY_CHANGED;
      CB.taskWork.open({ id: 't0a1b2c3', text: 'Find the SAML options', kind: 'research' }, '2026-12-22', { kind: 'research' });
      await until(() => dialog() && dialog().querySelector('.tw-ins'));
      const m = dialog();
      {
        // the space's path is words, not a code chip, and as narrow as a 412 window it breaks only after a slash
        window.DASH_DATA = { spaces: [{ path: '/home/you/workspaces/everything-for-this-quarter/main' }] };
        m.querySelector('.tw-title').dispatchEvent(new Event('input', { bubbles: true }));
        await until(() => /^~\/workspaces\/everything-for-this-quarter\/task-find-the-saml-options\/$/.test(m.querySelector('.tw-plan .tw-path').textContent));
        m.style.width = '300px';
        m.querySelector('.tw-title').value = 'Find the SAML options in every identity provider we federate with';
        m.querySelector('.tw-title').dispatchEvent(new Event('input', { bubbles: true }));
        // breaks: the character before each line the path starts again on; a slash or a slug's hyphen, never a letter
        const p2 = m.querySelector('.tw-plan .tw-path'), chars = [];
        for (const n of [...p2.childNodes].filter(x => x.nodeType === 3)) for (let i = 0; i < n.length; i++) {
          const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + 1);
          const box = r.getClientRects()[0];
          if (box) chars.push([n.data[i], Math.round(box.top)]);
        }
        const breaks = chars.slice(1).filter((c, i) => c[1] > chars[i][1] + 2).map((c, i) => chars[chars.indexOf(c) - 1][0]);
        check('the task path is words that break only after a slash or a hyphen', [!!m.querySelector('.tw-plan code'), getComputedStyle(p2).fontFamily === getComputedStyle(m.querySelector('.tw-plan')).fontFamily, breaks.length > 0, breaks.every(b => b === '/' || b === '-'), p2.querySelectorAll('wbr').length === p2.textContent.split('/').length - 1],
          [false, true, true, true, true]);
        m.style.width = '';
        window.DASH_DATA = null;
        m.querySelector('.tw-title').value = 'Find the SAML options';
        m.querySelector('.tw-title').dispatchEvent(new Event('input', { bubbles: true }));
      }
      m.querySelector('.tw-ins').value = 'Compare the identity providers.';
      m.querySelector('.btn.ok').click();
      await until(() => m.dataset.job, 8000, () => `the task's job: err ${JSON.stringify(words(m.querySelector('.err')))} posts ${JSON.stringify(S.posts.length)}`);
      const id = m.dataset.job, sent = lastPost();
      check('Start posts the task\'s start as a job', [sent.day, sent.id, sent.kind, sent.job, sent.title], ['2026-12-22', 't0a1b2c3', 'research', true, 'Find the SAML options']);
      check('the dialog is the job\'s view: title, line, Run in background focused, the form gone', [title(m), jline(m), foot(m), focused(m), !!m.querySelector('.tw-ins')],
        ['Work on task', 'Making the task space for Find the SAML options', ['Run in background'], true, false]);
      press('Escape', m);
      check('Esc sends it to the background, asking nothing', [!!dialog(), !!document.querySelector('.modal')], [false, false]);
      const path = '/home/you/ws/task-find-the-saml-options';
      SPACES.push(path);
      S.end(id, { text: 'Made the task space task-find-the-saml-options: its agent gets the instructions when you open it', go: { label: 'Open workspace', view: 'workspace', args: { path } },
        result: { kind: 'research', path, workspace: path, title: 'Find the SAML options', instructions: 'Compare the identity providers.' } });
      refresh();
      await until(() => TODAY_CHANGED > was);
      check('once it ends today\'s list loads again; nothing opened, no dialog', [opened(), !!dialog()], [[], false]);
      // its pill's Open workspace goes where the dialog's Open goes, at once: no dialog with a second
      // Open in it (W116 walk #2)
      const pillGo = () => { const p = [...document.querySelectorAll('#toast > .nb:not(.nb-gone):not(.mo-ghost)')].find(e => /Made the task space/.test(e.textContent)); return p && p.querySelector('[data-nb="go"]'); };
      await until(() => pillGo(), 4000, () => `the done pill: record ${JSON.stringify((CB.activity.all().find(r => r.id === id) || {}).seen)} ${JSON.stringify((CB.activity.all().find(r => r.id === id) || {}).state)} toast ${JSON.stringify(document.querySelector('#toast') && document.querySelector('#toast').textContent)} notify ${typeof (CB.notify && CB.notify.fail)}`);
      const pillLabel = pillGo().textContent;
      pillGo().click();
      await until(() => OPENED.length === 2, 4000, () => `opened ${JSON.stringify(opened())}`);
      check('the done pill\'s Open workspace lands as the dialog\'s Open does, no dialog, its record seen', [pillLabel, opened(), !!dialog(), CB.activity.all().find(r => r.id === id).seen],
        ['Open workspace', [['workspace', path], ['chat', path, 'Compare the identity providers.']], false, true]);
      OPENED.length = 0;
      CB.activity.open(id);
      await until(() => dialog() && dialog().dataset.state === 'done');
      check('the bell\'s Open brings back how it ended', [title(dialog()), foot(dialog())], ['Work on task', ['Open workspace', 'Done']]);
      dialog().querySelector('[data-act="open"]').click();
      await until(() => OPENED.length === 2);
      check('Open shows the task space, its agent asked the instructions', opened(), [['workspace', path], ['chat', path, 'Compare the identity providers.']]);
    });

    await part('Scratch space makes its space in one step', async () => {
      const posts = S.posts.length;
      CB.taskWork.scratch();
      await until(() => document.querySelector('.modal.tw-scratch input'));
      const m = document.querySelector('.modal.tw-scratch'), input = m.querySelector('input');
      TODAY_REFUSE = 'the list is locked';
      input.value = 'Try the CSV parser';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      press('Enter', input);
      await until(() => words(m.querySelector('.err')));
      check('a refused add says why in the dialog, the field kept, nothing started', [words(m.querySelector('.err')), input.value, S.posts.length - posts, !!document.querySelector('.modal.tw-dialog')],
        ["Cannot add it to today's list: the list is locked", 'Try the CSV parser', 0, false]);
      TODAY_REFUSE = '';
      m.querySelector('[data-sc="ok"]').click();
      await until(() => m.dataset.job, 8000, () => `the scratch job: err ${JSON.stringify(words(m.querySelector('.err')))}`);
      const sent = lastPost();
      check('Create space adds the task and posts its start as an Other task space, the words its instructions', [TODAY_ADDS.at(-1).text, sent.id, sent.kind, sent.title, sent.instructions, sent.job],
        ['Try the CSV parser', 't0scr001', 'other', 'Try the CSV parser', 'Try the CSV parser', true]);
      check('the same dialog becomes the job\'s view, no second dialog', [title(m), jline(m), foot(m), focused(m), !!m.querySelector('input'), !!document.querySelector('.modal.tw-dialog')],
        ['New scratch space', 'Making the task space for Try the CSV parser', ['Run in background'], true, false, false]);
      press('Escape', m);
      check('Esc sends it to the background', !!document.querySelector('.modal.tw-scratch'), false);
    });

    await part('a task with work already shows it', async () => {
      OPENED.length = 0;
      TASK_WORK = { kind: 'research', path: '/home/you/ws/task-old' };
      CB.taskWork.open({ id: 't0d4e5f6', text: 'Read the notes', kind: 'research' }, '2026-12-22', { kind: 'research' });
      await until(() => dialog() && dialog().querySelector('.tw-ins'));
      dialog().querySelector('.tw-ins').value = 'Read them.';
      dialog().querySelector('.btn.ok').click();
      await until(() => OPENED.length);
      check('the dialog closes and the work shows, as before', [!!dialog(), opened()], [false, [['workspace', '/home/you/ws/task-old']]]);
      TASK_WORK = null;
    });

    check('the page threw no error', ERRORS, []);
  } catch (e) {
    OUT.error = String(e && e.stack || e);
  }
  OUT.passed = `${OUT.cases.filter(x => x.ok).length} of ${OUT.cases.length}`;
  document.getElementById('out').textContent = JSON.stringify(OUT);
})();
