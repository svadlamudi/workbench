'use strict';
// breakupcases.js: the browser test of Break Up Changes, run in breakup.html (run.mjs). In the ticket's
// space it is offered (the palette, the Changes view's More menu, the stack chip's menu, the Stacks
// tab's head), in a group of its stack not; its dialog lists the changed files in no piece, Suggest
// Pieces sends the mode, the number and the words and draws the pieces proposed with their groups,
// branches and bases; files move by selection and the mode changes the bases; Create sends the pieces
// as a job the same dialog then shows (bg-work round 2: a part per group, how it went, Open stack and
// Done; nothing moves by itself; Open stack goes to the Stacks tab). Suggest groups' progress strip:
// one quiet line that opens on its steps, done ones ticked, and what Claude writes, read as the groups
// it forms (the raw text when it is no answer); Stop stops the job and keeps the plan; a failure opens
// it; a job running already is joined and followed; closing the dialog leaves it going, its line in
// the Changes pane, which brings the dialog back following it, and the dialog opened again takes the
// proposal kept. A making held: Run in background, its line, brought back, Stop keeping the group
// made. It writes {cases: [{label, ok, got, want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(50); } return true; }
  const dlg = () => document.querySelector('.modal.bk-dialog');
  const q = s => dlg() && dlg().querySelector(s);
  const qa = s => (dlg() ? [...dlg().querySelectorAll(s)] : []);
  const buckets = () => qa('.bk-bucket').map(b => [b.dataset.to, [...b.querySelectorAll('.bk-file')].map(f => f.dataset.path)]);
  const menuRows = () => [...document.querySelectorAll('#menu:not(.hidden) .mi')].map(m => (m.querySelector('.cb-mlabel') || m).textContent);
  // the progress strip as it reads: its state, its line, open or not, Stop shown, and open, each step's
  // state and words
  const strip = () => {
    const el = q('.bk-prog');
    if (!el || el.classList.contains('hidden')) return null;
    const open = q('.bk-prog-toggle').getAttribute('aria-expanded') === 'true';
    return { state: el.dataset.state, line: q('.bk-prog-now').textContent, open, body: !q('.bk-prog-body').hidden, stop: !q('.bk-prog-stop').disabled,
      steps: open ? qa('.bk-step').map(x => `${x.dataset.st}: ${x.textContent}`) : [] };
  };
  const pushed = evs => { for (const ev of evs) BREAKUP.push(ev); };
  // rows are the groups Claude is writing as the strip lists them, a forming one marked …
  // reads are Claude's reads and searches as the open strip lists them, the live one marked …
  const reads = () => qa('.bk-prog-reads:not(.hidden) .bk-read').map(li => (li.querySelector('.ld-spin') ? '… ' : '') + li.textContent);
  // seen: el shows whole inside the scroller box
  const seen = (el, box) => { const a = el.getBoundingClientRect(), b = box.getBoundingClientRect(); return a.top >= b.top - 1 && a.bottom <= b.bottom + 1; };
  const rows = () => qa('.bk-prog-groups:not(.hidden) .bk-group').map(li => (li.classList.contains('forming') ? '… ' : '') + li.textContent);
  // coloured lists the boxes shown in el, el too, with a coloured text or border: red, green and blue
  // apart by 24 of 255 or more (a colour-mix computes as color(srgb r g b), each of 1); neutral, none
  const coloured = el => [el, ...el.querySelectorAll('*')].filter(x => x.checkVisibility()).flatMap(x => {
    const cs = getComputedStyle(x);
    return [cs.color, cs.borderTopColor].filter(c => {
      const v = (c.match(/[\d.]+/g) || []).slice(0, 3).map(n => Number(n) * (c.startsWith('color(') ? 255 : 1));
      return v.length === 3 && Math.max(...v) - Math.min(...v) >= 24;
    }).map(c => `${x.tagName.toLowerCase()}.${[...x.classList].join('.')}: ${c}`);
  });
  const neutral = el => !coloured(el).length;
  // the job a dialog shows (CB.jobs.watch): how it ended, its parts, its buttons
  const ended = () => (q('.jb-end .jb-t') || {}).textContent || '';
  const parts = () => qa('.jb-part').map(x => [x.dataset.state, (x.querySelector('.jb-name') || {}).textContent, (x.querySelector('.jb-words') || {}).textContent]);
  const btns = () => qa('.row-btns button').map(b => b.textContent);
  // marks are the parts' marks: the turning ring, else the still mark (✓, ✕, or – for one not at work)
  const marks = () => qa('.jb-part').map(x => (x.querySelector('.ld-spin') ? 'ring' : (x.querySelector('.jb-g') || {}).textContent));
  const subLine = () => (q('.wm-sub:not(.hidden)') || {}).textContent || '';
  const stops = () => BREAKUP.calls.filter(c => /^\/api\/activity\/[^/]+\/stop$/.test(c[0])).map(c => c[0].split('/')[3]);
  const jobLine = () => document.querySelector('#viewChanges .cvp-job .bk-line.ld-job');
  addEventListener('DOMContentLoaded', async () => {
    try {
      const { SPACE, ROOT } = STACK;
      await until(() => READY && S.pid === 'acme-12' && wbprofile.isLoaded() && (wbprofile.get().dirs || {}).spaces === '/home/me/ws');
      check('offered in the ticket\'s space', [CB.breakup.offered(), CB.breakup.takes(SPACE), CB.breakup.takes(ROOT + '/G2')], [true, true, false]);
      document.querySelector(`#wsbar .ws-tab[data-ws="${SPACE}"] .ws-stack`).click();
      check('the stack chip\'s menu offers it', menuRows().includes('Break up changes…'), true);
      hideMenu();
      await CB.ws.setStack('G2');
      check('not offered while a group shows', CB.breakup.offered(), false);
      await CB.ws.setStack('');

      CB.breakup.open();
      await until(() => q('.bk-buckets'));
      check('the dialog asked for the space\'s changes', CALLS.filter(c => c.startsWith('GET /api/stacks/breakup')), ['GET /api/stacks/breakup?ws=' + encodeURIComponent(SPACE)]);
      // a3-35: the one dialog system: an icon head with the context line and ✕, a footer with esc and ⌘↵, no native select
      check('it is a dialog of the modal system: icon head, the changes summed up, ✕, key hints', [dlg().classList.contains('wm'), !!q('.wm-hd .wm-tile svg'), q('.wm-hd h2').textContent, q('.wm-hd .wm-sub').textContent, !!q('.wm-hd .wm-x'), !!q('.cancel').dataset.key, !!q('.ok').dataset.key, qa('select').length],
        [true, true, 'Break up changes', 'ACME-12 · 5 files in api, web · +85 −36 · against origin/main', true, true, true, 0]);
      check('a file row: its name, then its folder dimmed, apart', (() => { const f = q('.bk-file[data-path="api/cache.go"]'), n = f.querySelector('.bk-name'), d = f.querySelector('.bk-dir'); return [n.textContent, d.textContent, d.getBoundingClientRect().left - n.getBoundingClientRect().right >= 6]; })(), ['cache.go', 'api', true]);
      // a3-37: why Create is off is written beside it, and a click there goes to what is in the way
      check('why Create is off is written in the footer', q('.wm-ft .wm-fl').textContent, 'Add a group first');
      check('every file starts in no group; Create waits for a group', [buckets(), q('.ok').disabled], [[['-1', BREAKUP.changes.files.map(f => f.path)]], true]);
      check('Stacked is picked first', q('.dn-mode [aria-checked="true"]').dataset.mode, 'stacked');

      q('.bk-words').value = 'cache first';
      q('.bk-words').dispatchEvent(new Event('input', { bubbles: true }));
      q('.bk-count [data-count="2"]').click();
      check('the number of groups is a segmented control', [q('.bk-count [aria-checked="true"]').dataset.count, q('.bk-propose').textContent], ['2', 'Suggest groups']);
      q('.bk-propose').click();
      await until(() => qa('.bk-bucket').length === 3);
      check('Suggest groups sends the space, the mode, the number and the words', BREAKUP.calls[0], ['/api/stacks/breakup/propose', { ws: SPACE, mode: 'stacked', count: 2, instructions: 'cache first' }]);
      check('the pieces proposed show, store.go left out', buckets(), [['-1', ['api/store.go']], ['0', ['api/cache.go', 'api/cache_test.go']], ['1', ['web/ui.js', 'web/old.js']]]);
      check('each with its group, branch, bases and why', qa('.bk-bucket[data-to="0"], .bk-bucket[data-to="1"]').map(b => [b.querySelector('.bk-id').textContent, b.querySelector('.bk-branch').textContent,
        [...b.querySelectorAll('.bk-on')].map(x => x.textContent), b.querySelector('.bk-why').textContent]),
        [['G11', 'me/ACME-12-add-the-token-cache', ['api ← origin/main'], 'The cache and its tests.'], ['G12', 'me/ACME-12-use-the-cache-in-the-ui', ['web ← origin/main'], 'The UI.']]);
      check('the note shows', q('.bk-note').textContent, 'Cache first, then the UI.');
      // the seconds are the page's clock: a loaded machine may take one more
      const secs = x => ({ ...x, line: x.line.replace(/\b\d+s\b/, 'Ns') });
      check('done, the strip stays as one quiet line, closed, without Stop', secs(strip()), { state: 'done', line: 'Suggested 2 groups in Ns', open: false, body: false, stop: false, steps: [] });
      q('.bk-prog-toggle').click();
      check('opened, it lists the steps, each ticked, with what each found', strip().steps, ['done: Reading the changes: 5 files, +85 −36, in 2 repos', 'done: What Claude gets: the diffs of all 5 files',
        'done: Asking Claude', 'done: Checking the answer: 2 groups proposed; 1 file left out went into Remaining changes']);
      check('and what Claude wrote, read as its groups, one line each, and its note; not the raw text', [rows(), q('.bk-prog-tail').classList.contains('hidden')],
        [['G11 · Add the token cache · 2 files', 'G12 · Use the cache in the UI · 2 files', 'Cache first, then the UI.'], true]);
      q('.bk-prog-toggle').click();
      check('closed again', [strip().open, strip().body], [false, false]);

      q('.bk-file[data-path="api/store.go"]').click();
      check('a click selects a file', [q('.bk-selwords').textContent, q('.bk-file[data-path="api/store.go"]').classList.contains('sel')], ['1 file selected', true]);
      q('.bk-moveto').click();
      check('Move to opens the one menu: the groups by title, then Not in a group', menuRows(), ['G11 · Add the token cache', 'G12 · Use the cache in the UI', 'Not in a group']);
      [...document.querySelectorAll('#menu .mi')][1].click();
      check('Move to puts it in the piece', buckets()[2], ['1', ['api/store.go', 'web/ui.js', 'web/old.js']]);
      check('stacked: the second piece\'s api starts on the first', [...qa('.bk-bucket[data-to="1"] .bk-on')].map(x => x.textContent), ['api ← G11', 'web ← origin/main']);
      q('.dn-mode [data-mode="separate"]').click();
      check('separate: every repo starts on its base', [...qa('.bk-bucket[data-to="1"] .bk-on')].map(x => x.textContent), ['api ← origin/main', 'web ← origin/main']);
      const title = q('.bk-bucket[data-to="1"] .bk-title');
      title.value = '';
      title.dispatchEvent(new Event('input', { bubbles: true }));
      await sleep(50);
      check('a group without a title: no made-up branch, the field marked, the reason by Create', [q('.bk-bucket[data-to="1"] .bk-branch').textContent, title.classList.contains('bk-need'), q('.ok').disabled, q('.wm-ft .wm-fl').textContent, q('.bk-propose').textContent],
        ['branch named after the title', true, true, 'Group 2 needs a title: it is the commit\'s subject', 'Suggest groups']);
      q('.wm-ft .wm-fl').click();
      check('a click on the reason goes to the title in the way', document.activeElement === title, true);
      title.value = 'Wire the UI';
      title.dispatchEvent(new Event('input', { bubbles: true }));
      check('a title typed renames its branch', q('.bk-bucket[data-to="1"] .bk-branch').textContent, 'me/ACME-12-wire-the-ui');
      check('the footer says what will happen', [q('.bk-plan').textContent, q('.ok').textContent, q('.ok').disabled],
        ['Creates 2 groups (G11–G12), each on its own branch off the base, one commit each. The workspace itself stays as it is.', 'Create 2 groups', false]);

      const shownBefore = CB.rp.active(), toasts = document.querySelectorAll('#toast .toast, .nt-pill').length;
      q('.ok').click();
      await until(() => dlg() && dlg().dataset.state === 'done');
      check('Create sends the pieces', BREAKUP.calls[1], ['/api/stacks/breakup', { ws: SPACE, mode: 'separate', pieces: [
        { title: 'Add the token cache', files: ['api/cache.go', 'api/cache_test.go'] }, { title: 'Wire the UI', files: ['api/store.go', 'web/ui.js', 'web/old.js'] }] }]);
      check('as a job the same dialog shows: the form gone, how it went, a part per group, Open stack and Done', [!!q('.bk-buckets'), q('h2').textContent, ended(), parts(), btns()],
        [false, 'Break up changes · ACME-12', 'Made 2 groups', [['done', 'G11', 'Add the token cache'], ['done', 'G12', 'Wire the UI']], ['Open stack', 'Done']]);
      check('nothing moved by itself: the dialog stays, the right panel as it was, no toast', [!!dlg(), CB.rp.active(), document.querySelectorAll('#toast .toast, .nt-pill').length], [true, shownBefore, toasts]);
      q('.row-btns [data-act="open"]').click();
      await until(() => !dlg() && CB.rp.active() === 'stacks');
      check('Open stack closes it and shows the Stacks tab', [!!dlg(), CB.rp.active()], [false, 'stacks']);

      const cmd = CB.palette.commands().find(c => c.id === 'stack.breakup');
      check('the palette offers it beside the editor, not on the Board', [!!cmd && cmd.when({ place: 'editor' }), !!cmd && cmd.when({ place: 'board' })], [true, false]);
      // a3-33: where it does not apply it is listed greyed with the reason, not hidden
      await CB.ws.setStack('G2');
      check('on a group the palette lists it greyed, with why', [cmd.when({ place: 'editor' }), cmd.off({ place: 'editor' })], [true, 'A group is already split: break up the ticket\'s own space']);
      await CB.ws.setStack('');
      check('and live again on the ticket\'s space', cmd.off({ place: 'editor' }), '');
      CB.views.show('changes');
      document.querySelector('#lpHead [data-act="menu"]').click();
      check('the Changes pane\'s slot menu offers it, and no menu button of the pane\'s own stands beside it', [document.querySelectorAll('#viewChanges [data-act="more"]').length, menuRows().some(t => t.includes('Break up changes…'))], [0, true]);
      hideMenu();

      // the progress strip, step by step, on a stream the test writes to
      CB.breakup.open();
      await until(() => q('.bk-buckets'));
      const before = buckets();
      BREAKUP.hold = true;
      BREAKUP.calls.length = 0;
      q('.bk-propose').click();
      await until(() => BREAKUP.reads === 2 && !!BREAKUP.running, 20000, 'the job\'s events are read');
      const job2 = BREAKUP.running;
      check('Suggest groups is a job of the store: its record, on the Changes pane, about the ticket', (r => [r.job.name, r.key, r.place, r.text])(CB.activity.all().find(x => x.id === job2) || { job: {} }),
        ['breakup.propose', 'ACME-12', { view: 'changes', ref: SPACE }, 'Suggesting groups']);
      pushed(BREAKUP.steps.slice(0, 1));
      await until(() => strip() && strip().line === 'Reading the changes');
      // (the loading standard: a long job's time so far shows from 10 s, loadcases.js)
      check('running, it is one line, closed: a spinner, the step, no clock under 10 s, Stop', [strip(), !!q('.bk-prog-icon .ld-spin'), q('.bk-prog-time').textContent === '' && q('.bk-usual').hidden, q('.bk-propose').disabled, q('.bk-propose').textContent],
        [{ state: 'running', line: 'Reading the changes', open: false, body: false, stop: true, steps: [] }, true, true, true, 'Suggesting…']);
      check('the step is told politely; the toggle says it opens', [q('.bk-prog-now').getAttribute('aria-live'), q('.bk-prog-toggle').getAttribute('aria-controls'), q('.bk-prog-toggle').getAttribute('aria-expanded')], ['polite', 'bkProgBody', 'false']);
      check('nothing in it is coloured while it runs', coloured(q('.bk-prog')), []);
      pushed(BREAKUP.steps.slice(1, 5));
      // lines long enough to wrap: the tail's 8 lines overflow it
      const said = Array.from({ length: 12 }, (_, i) => `line ${i + 1} ` + 'of what Claude writes, '.repeat(8));
      pushed([{ type: 'text', delta: said.join('\n') }]);
      await until(() => strip().line === 'Asking Claude · writing its answer');
      check('Claude at work: the step with what it is doing', strip().line, 'Asking Claude · writing its answer');
      q('.bk-prog-toggle').click();
      check('opened: the steps done ticked, the current one live, the rest to come', strip().steps, ['done: Reading the changes: 5 files, +85 −36, in 2 repos', 'done: What Claude gets: the diffs of all 5 files',
        'now: Asking Claude', 'todo: Checking the answer']);
      check('open and running, nothing in it is coloured either', coloured(q('.bk-prog')), []);
      check('one loading indicator marks it running: on the line and on the current step, the same', qa('.bk-prog .ld-spin').map(x => x.closest('.bk-step') ? 'step ' + x.closest('.bk-step').dataset.step : 'line'), ['line', 'step ask']);
      const tail = q('.bk-prog-tail');
      check('what Claude writes that is no answer: its last 8 lines, raw, in monospace, scrolled to the end', [tail.textContent.split('\n').map(l => l.split(' of ')[0]), tail.scrollHeight > tail.clientHeight, tail.scrollTop + tail.clientHeight >= tail.scrollHeight - 1],
        [['line 5', 'line 6', 'line 7', 'line 8', 'line 9', 'line 10', 'line 11', 'line 12'], true, true]);
      check('the raw text is in monospace, and no groups are listed', [getComputedStyle(tail).fontFamily.includes('Mono'), rows()], [true, []]);
      // a short window: the dialog's form, a grid, scrolls rather than squeezing the strip's row
      const tall = () => Math.round(q('.bk-prog').getBoundingClientRect().height) >= q('.bk-prog-line').offsetHeight + q('.bk-prog-body').offsetHeight;
      dlg().style.maxHeight = '360px';
      check('in a short dialog the open strip keeps its height', [tall(), q('.bk-form').scrollHeight > q('.bk-form').clientHeight], [true, true]);
      dlg().style.maxHeight = '';
      CB.motion.reduced(false);
      q('.bk-prog-toggle').click();
      check('its height eases closed', q('.bk-prog').getAnimations().length > 0, true);
      CB.motion.reduced(true);
      q('.bk-prog-toggle').click();
      check('under reduced motion it opens at once', [q('.bk-prog').getAnimations().length, strip().open], [0, true]);
      CB.motion.reduced(null);

      q('.bk-prog-stop').click();
      await until(() => stops().length === 1);
      check('Stop stops the job (the store\'s Stop) at once, and the groups stay as they were', [stops(), JOBSRV.rec(job2).state, strip().state, secs(strip()).line, strip().stop, buckets(), q('.bk-propose').disabled],
        [[job2], 'stopped', 'stopped', 'Stopped after Ns; the groups are as they were', false, before, false]);
      check('stopped, nothing is coloured as an error', [coloured(q('.bk-prog')), strip().steps.filter(x => x.startsWith('failed'))], [[], []]);

      q('.bk-propose').click();
      await until(() => !!BREAKUP.running && BREAKUP.running !== job2 && BREAKUP.reads === 3, 20000, 'the next job\'s events are read');
      const job3 = BREAKUP.running;
      check('the next suggestion starts the strip anew, closed', [strip().state, strip().open], ['running', false]);
      // an error longer than the line: it wraps, whole
      const why = 'claude failed: API Error: 529 overloaded: ' + 'the service is busy, try again in a minute; '.repeat(4).trim();
      pushed(BREAKUP.steps.slice(0, 2).concat([{ type: 'done', ok: false, error: why }]));
      await until(() => strip().state === 'failed');
      check('a failure opens the strip on the error, whole on its line, the step it failed at marked', [strip(), q('.bk-prog-now').scrollWidth <= q('.bk-prog-now').clientWidth && q('.bk-prog-now').getClientRects().length === 1 && q('.bk-prog-now').offsetHeight > q('.bk-prog-time').offsetHeight * 1.5, buckets()],
        [{ state: 'failed', line: 'No groups suggested: ' + why, open: true, body: true, stop: false, steps: ['failed: Reading the changes: 5 files, +85 −36, in 2 repos', 'todo: What Claude gets', 'todo: Asking Claude', 'todo: Checking the answer'] },
          true, before]);
      check('failed, it is coloured: its line and its step; the steps to come stay neutral', [neutral(q('.bk-prog-now')), neutral(q('.bk-step[data-st="failed"]')), neutral(q('.bk-step[data-st="todo"]'))], [false, false, true]);
      BREAKUP.end();
      await until(() => JOBSRV.rec(job3).state === 'failed' && JOBSRV.rec(job3).seen, 5000, false);
      check('its record failed with why, Retry offered; watched here, so seen', [JOBSRV.rec(job3).text, JOBSRV.rec(job3).can.retry, JOBSRV.rec(job3).seen], ['No groups suggested: ' + why, true, true]);

      // another tab started one for the space: Suggest groups joins it and follows it to its groups
      const other = await (await fetch('/api/stacks/breakup/propose', { method: 'POST', body: JSON.stringify({ ws: SPACE, mode: 'stacked', count: 0, instructions: '' }) })).json();
      q('.bk-propose').click();
      await until(() => BREAKUP.reads === 4, 20000, 'the running job\'s events are read');
      pushed(BREAKUP.steps);
      BREAKUP.end();
      await until(() => strip().state === 'done');
      check('a job running already for the space is joined and followed to its groups', [BREAKUP.running, buckets().length, strip().state, secs(strip()).line, strip().open, JOBSRV.rec(other.job.id).state], ['', 3, 'done', 'Suggested 2 groups in Ns', false, 'done']);

      q('.bk-propose').click();
      await until(() => BREAKUP.reads === 5 && !!BREAKUP.running, 20000, 'the last job\'s events are read');
      const job4 = BREAKUP.running;
      // Claude's reads and searches, in the server's words, on the line as it is at them and listed open
      const tool = (name, text) => ({ type: 'tool', name, detail: 'x', text });
      pushed(BREAKUP.steps.slice(0, 5).concat([tool('Read', 'Reading the diff of api/cache.go')]));
      await until(() => strip().line === 'Asking Claude · Reading the diff of api/cache.go');
      check('a read, on the line beside the one indicator', [q('.bk-prog-icon .ld-spin') !== null, reads()], [true, []]);
      q('.bk-prog-toggle').click();
      check('open: the read listed, live', reads(), ['… Reading the diff of api/cache.go']);
      pushed([tool('Read', 'Reading api/store.go'), tool('Grep', 'Searching for TokenCache in api')]);
      await until(() => strip().line === 'Asking Claude · Searching for TokenCache in api');
      check('more: the latest live, the others done', [reads(), qa('.bk-prog-reads .ld-spin').length],
        [['Reading the diff of api/cache.go', 'Reading api/store.go', '… Searching for TokenCache in api'], 1]);
      pushed(Array.from({ length: 8 }, (_, i) => tool('Read', `Reading web/f${i}.js`)));
      await until(() => strip().line === 'Asking Claude · Reading web/f7.js');
      check('many: the last 8, and how many before, scrolled to the latest', [reads(), seen(qa('.bk-read').pop(), q('.bk-prog-reads'))],
        [['3 before', ...Array.from({ length: 7 }, (_, i) => `Reading web/f${i}.js`), '… Reading web/f7.js'], true]);
      check('reading, nothing is coloured', coloured(q('.bk-prog')), []);
      // the groups as they land: half a piece, then the rest
      pushed([{ type: 'text', delta: 'Here is the split:\n```json\n{"pieces": [' }]);
      await until(() => strip().line === 'Asking Claude · writing its answer');
      check('writing: no read live any more', qa('.bk-prog-reads .ld-spin').length, 0);
      check('the answer begun, before its first group: the groups in place of the reads', [rows(), q('.bk-prog-tail').classList.contains('hidden'), reads()], [['The first group is on its way'], true, []]);
      pushed([{ type: 'text', delta: '{"title": "Add the token ca' }]);
      await until(() => rows().length && rows()[0].endsWith(' ca'));
      check('half a piece: its group forming, its title so far, no count before its files', rows(), ['… G11 · Add the token ca']);
      pushed([{ type: 'text', delta: 'che", "files": ["api/cache.go", "api/cache_test.go"], "why": "The cache."}, {"title": "Use the cache' }]);
      await until(() => rows().length === 2);
      check('the rest of it: the group whole, the next one forming, marked by the one indicator', [rows(), qa('.bk-group.forming .ld-spin').length],
        [['G11 · Add the token cache · 2 files', '… G12 · Use the cache'], 1]);
      check('forming, nothing is coloured', coloured(q('.bk-prog')), []);
      pushed([{ type: 'text', delta: ' in the UI", "files": ["web/ui.js"]}], "note": "Cache first' }]);
      await until(() => rows().length === 3);
      check('both whole, and the note as it streams', rows(), ['G11 · Add the token cache · 2 files', 'G12 · Use the cache in the UI · 1 file', 'Cache first']);
      dlg().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await until(() => !dlg());
      check('closing the dialog leaves the job going: no Stop sent, its record running', [stops(), JOBSRV.rec(job4).state], [[job2], 'running']);
      CB.views.show('changes');
      await until(() => !!jobLine());
      check('the Changes pane shows its line while it runs', jobLine().querySelector('.ld-t').textContent, 'Suggesting groups');
      jobLine().click();
      await until(() => q('.bk-prog') && strip() && strip().state === 'running' && BREAKUP.reads === 6, 20000, 'the dialog brought back follows the job');
      check('a click on the line brings the dialog back, following the job from its first event', [strip().state, BREAKUP.running], ['running', job4]);
      pushed(BREAKUP.steps);
      BREAKUP.end();
      await until(() => strip().state === 'done');
      await until(() => !jobLine());
      check('done there: its groups, the line gone, seen as it ended in sight', [buckets().length, !!jobLine(), JOBSRV.rec(job4).seen], [3, false, true]);
      dlg().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await until(() => !dlg());
      CB.breakup.open();
      await until(() => q('.bk-buckets') && strip());
      check('opened again, the dialog takes the proposal the store keeps, as asked', [buckets().length, strip().state, q('.bk-note').textContent, q('.bk-words').value],
        [3, 'done', 'Cache first, then the UI.', '']);
      BREAKUP.hold = false;

      // a making held: Run in background, its line, brought back, Stop keeping the group made
      BREAKUP.makeHold = true;
      q('.bk-title').value = q('.bk-title').value || 'Add the token cache';
      const formSub = subLine();
      q('.ok').click();
      await until(() => dlg() && dlg().dataset.state === 'running');
      check('making: its line counting the groups, a part per group, Run in background and Stop', [q('.jb-line .ld-t') && q('.jb-line .ld-t').textContent, parts().map(p => p[0]), btns()],
        ['Making 2 groups', ['running', 'queued'], ['Run in background']]);
      check('only the group being made turns; the one waiting its turn is still', marks(), ['ring', '–']);
      q('.row-btns .btn.ok').click();
      await until(() => !dlg() && !!jobLine());
      check('Run in background leaves it going, its line in the Changes pane', jobLine().querySelector('.ld-t').textContent, 'Making 2 groups');
      CB.breakup.open();
      await until(() => dlg() && dlg().dataset.job);
      check('Break up again on the workspace brings the making back, not a new form', [!!q('.bk-buckets'), dlg().dataset.state], [false, 'running']);
      check('brought back, it keeps the changes\' line the form had', [!!formSub, subLine()], [true, formSub]);
      q('.ld-cancel').click();
      await until(() => dlg().dataset.state === 'stopped');
      const second = BREAKUP.makeBody.pieces[1].title;
      check('Stop keeps the group made and says so, with why it is not retried; Open stack, Done and Break up what is left', [ended(), (q('.jb-also') || {}).textContent, parts().map(p => p[0]), btns()],
        ['Stopped: made 1 of 2 groups', 'G11 is made already: break up what is left anew', ['done', 'queued'], ['Open stack', 'Done', 'Break up what is left']]);
      check('the group it never started reads not made, still, in no colour', [marks(), parts()[1][2], neutral(qa('.jb-part')[1])], [['✓', '–'], `${second} (not made)`, true]);
      q('.row-btns [data-act="done"]').click();
      await until(() => !dlg());

      // a making that fails undoes what it made: the group it failed on ✕, the one undone still and
      // neutral; Try again runs it anew, timed from the Retry (on the whole workspace: what the
      // making stopped above left is breakupleft's)
      CB.breakup.open('', { whole: true });
      await until(() => q('.bk-buckets') && q('.ok') && !q('.ok').disabled);
      q('.ok').click();
      await until(() => dlg() && dlg().dataset.state === 'running');
      BREAKUP.made('failed', 'G12 web: cannot commit', 1);
      await until(() => dlg().dataset.state === 'failed');
      const failedJob = dlg().dataset.job, first = BREAKUP.makeBody.pieces[0].title;
      check('failed: why, what it undid, the undone group still and neutral, the failed one ✕; Close and Try again',
        [ended(), (q('.jb-also') || {}).textContent, parts().map(p => [p[0], p[1]]), parts()[0][2], marks(), neutral(qa('.jb-part')[0]), btns()],
        ['Not made: G12 web: cannot commit', 'Undid G11', [['undone', 'G11'], ['failed', 'G12']], `${first} (undone)`, ['–', '✕'], true, ['Close', 'Try again']]);
      JOBSRV.rec(failedJob).at -= 13000;
      await sleep(600);
      q('.row-btns [data-act="retry"]').click();
      await until(() => dlg().dataset.state === 'running');
      BREAKUP.made('done');
      await until(() => dlg().dataset.state === 'done');
      check('Try again makes them: its time is the Retry\'s own, not counted from the first Create', [ended(), marks(), (q('.jb-took') || {}).textContent || ''], ['Made 2 groups', ['✓', '✓'], '']);
      q('.row-btns [data-act="done"]').click();
      await until(() => !dlg());

      // a making brought back where it was not started (another tab): the changes' line read again
      const elsewhere = await (await JOBSRV.start({ ws: SPACE }, { name: 'breakup.create', key: 'ACME-12', text: 'Making 2 groups', place: { view: 'stack', ref: ROOT }, stop: true,
        go: { label: 'Open stack', view: 'workspace', args: { path: SPACE, pane: 'stacks' } } })).json();
      await CB.activity.refresh();
      CB.jobs.open(elsewhere.job.id);
      await until(() => dlg() && dlg().dataset.job === elsewhere.job.id && subLine());
      check('brought back in another tab, the making reads the changes\' line again', subLine(), formSub);
      JOBSRV.end(elsewhere.job.id, { state: 'stopped', text: 'Stopped: made 0 of 2 groups' });
      await CB.activity.refresh();
      await until(() => dlg().dataset.state === 'stopped');
      q('.row-btns [data-act="done"]').click();
      await until(() => !dlg());

      // two tabs press Create: the other tab's making took the workspace first; this one follows it
      CB.breakup.open();
      await until(() => q('.bk-buckets') && q('.ok') && !q('.ok').disabled);
      const pieces = buckets().length;
      const first2 = await (await JOBSRV.start({ ws: SPACE }, { name: 'breakup.create', key: 'ACME-12', text: 'Making 2 groups', place: { view: 'stack', ref: ROOT }, stop: true,
        go: { label: 'Open stack', view: 'workspace', args: { path: SPACE, pane: 'stacks' } } })).json();
      JOBSRV.parts(first2.job.id, BREAKUP.makeBody.pieces.map((p, i) => ({ key: 'G' + (11 + i), text: p.title, state: i ? 'queued' : 'running' })), 0);
      BREAKUP.making = first2.job.id;
      q('.ok').click();
      await until(() => dlg() && dlg().dataset.job === first2.job.id);
      check('Create beaten by another tab: the form goes, the dialog follows its making and says so above the run', [pieces > 0, !!q('.bk-buckets'), (q('.bk-theirs') || {}).textContent, dlg().dataset.state, marks(), btns(), (q('.err') || {}).textContent || ''],
        [true, false, 'Already being made from another tab', 'running', ['ring', '–'], ['Run in background'], '']);
      check('the note stands above the run', !!q('.bk-theirs') && !!q('.jb-job') && !!(q('.bk-theirs').compareDocumentPosition(q('.jb-job')) & Node.DOCUMENT_POSITION_FOLLOWING), true);
      BREAKUP.made('done');
      await until(() => dlg().dataset.state === 'done');
      check('and ends as its own would: Made, Open stack and Done, the note past tense', [ended(), btns(), q('.bk-theirs').textContent], ['Made 2 groups', ['Open stack', 'Done'], 'Made from another tab']);
      q('.row-btns [data-act="done"]').click();
      await until(() => !dlg());
      // a 409 naming no making (the other was not started in time): the form stays, with why
      CB.breakup.open();
      await until(() => q('.bk-buckets') && q('.ok') && !q('.ok').disabled);
      BREAKUP.refuse = () => ({ error: 'this workspace is being broken up already' });
      q('.ok').click();
      await until(() => (q('.err') || {}).textContent);
      check('a 409 naming no making keeps the form, its why in red', [!!q('.bk-buckets'), q('.err').textContent, !!q('.bk-theirs'), !!dlg().dataset.job], [true, 'this workspace is being broken up already', false, false]);
      BREAKUP.refuse = () => null;
      dlg().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await until(() => !dlg());
      // beaten again, and that making is stopped there (last: a stopped making keeps its suggestion): the note says where it started, the end line how it ended
      CB.breakup.open();
      await until(() => q('.bk-buckets') && q('.ok') && !q('.ok').disabled);
      const first3 = await (await JOBSRV.start({ ws: SPACE }, { name: 'breakup.create', key: 'ACME-12', text: 'Making 2 groups', place: { view: 'stack', ref: ROOT }, stop: true,
        go: { label: 'Open stack', view: 'workspace', args: { path: SPACE, pane: 'stacks' } } })).json();
      JOBSRV.parts(first3.job.id, BREAKUP.makeBody.pieces.map((p, i) => ({ key: 'G' + (11 + i), text: p.title, state: i ? 'queued' : 'running' })), 0);
      BREAKUP.making = first3.job.id;
      q('.ok').click();
      await until(() => dlg() && dlg().dataset.job === first3.job.id && dlg().dataset.state === 'running');
      BREAKUP.made('stopped');
      await CB.activity.refresh();
      await until(() => dlg().dataset.state === 'stopped');
      check('a making followed from another tab that stopped: the note says it started there, not that it is being made', [ended(), q('.bk-theirs').textContent], ['Stopped: made 1 of 2 groups', 'Started from another tab']);
      q('.row-btns [data-act="done"]').click();
      await until(() => !dlg());
      BREAKUP.makeHold = false;
      check('w133c: every titled element shown at the end shows its tooltip in the app popover', await tipSweep(document), []);
      check('the page threw no error', ERRORS, []);
    } catch (err) { OUT.error = String((err && err.stack) || err); }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT, null, 1);
  });
})();
