'use strict';
// pullkeptcases.js: Pull in latest main opens at once on the kept status (design/bg-work round 7),
// run in pullkept.html. For a space the page has read nothing of, the dialog reads the status as the
// last fetch left it (main-status fetch=0, which fetches nothing) and shows its rows at once, held
// under the loading bar with Pull in off, while the fetch runs; the fetch's answer replaces them
// whenever it comes, a kept read answering after it changing nothing. Opened again, the dialog stands
// on what the fetch read, its subtitle too. Not a job: no activity record. It writes {cases: [{label,
// ok, got, want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(25); } return true; }
  const part = async fn => { try { await fn(); } catch (err) { check(`no error: ${String(err).slice(0, 160)}`, String((err && err.stack) || err).slice(0, 600), ''); } };
  const q = s => document.querySelector(s), qa = s => [...document.querySelectorAll(s)];
  const words = el => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');

  // two spaces the page has read nothing of; each one's status, kept (fetch=0) and fetched, answered
  // when the case opens its gate
  const A77 = '/home/me/ws/ACME-77', A78 = '/home/me/ws/ACME-78', A79 = '/home/me/ws/ACME-79', A81 = '/home/me/ws/ACME-81';
  const A82 = '/home/me/ws/ACME-82', A83 = '/home/me/ws/ACME-83', A84 = '/home/me/ws/ACME-84';
  const repo = (name, behind, key) => ({ name, branch: `me/${key}`, behind, offers: [{ strategy: 'rebase' }], default: 'rebase' });
  // real is a repo as the server words one: its commit ahead, never pushed, offered rebase, merge and
  // skip, on Skip while up to date (pullmain.go's mainOffers)
  const real = (name, behind, key) => ({ name, branch: `me/${key}`, ahead: 1, behind, uncommitted: [], pushed: false,
    offers: [{ strategy: 'rebase' }, { strategy: 'merge' }, { strategy: 'skip' }], default: behind ? 'rebase' : 'skip' });
  const STATUS = {
    // w132f: a repo up to date as the kept status has it, behind once origin main is fetched (W132 walk:
    // 314 -> 405); every repo up to date, then one behind; every repo up to date after the fetch too
    [A82]: { kept: { repos: [real('api', 0, 'ACME-82'), real('web', 1, 'ACME-82')], title: 'Flip one' }, fetch: { repos: [real('api', 2, 'ACME-82'), real('web', 1, 'ACME-82')], title: 'Flip one' } },
    [A83]: { kept: { repos: [real('api', 0, 'ACME-83'), real('web', 0, 'ACME-83')], title: 'Flip from none' }, fetch: { repos: [real('api', 3, 'ACME-83'), real('web', 0, 'ACME-83')], title: 'Flip from none' } },
    [A84]: { kept: { repos: [real('api', 0, 'ACME-84'), real('web', 0, 'ACME-84')], title: 'All level' }, fetch: { repos: [real('api', 0, 'ACME-84'), real('web', 0, 'ACME-84')], title: 'All level' } },
    [A77]: { kept: { repos: [repo('api', 1, 'ACME-77')], title: 'Tidy the export' }, fetch: { repos: [repo('api', 3, 'ACME-77'), repo('web', 2, 'ACME-77')], title: 'Tidy the export' } },
    [A78]: { kept: { repos: [repo('api', 1, 'ACME-78'), repo('lib', 1, 'ACME-78')], title: 'Name the queue' }, fetch: { repos: [repo('api', 5, 'ACME-78')], title: 'Name the queue' } },
    // main behind, the fetch finding what the kept status already had (L-3)
    // the fetch finds more commits on origin/main than the kept status knew of: counts change, not rows
    [A81]: { kept: { repos: [repo('api', 1, 'ACME-81'), repo('web', 1, 'ACME-81')], title: 'Count again' }, fetch: { repos: [repo('api', 4, 'ACME-81'), repo('web', 12, 'ACME-81')], title: 'Count again' } },
    [A79]: { kept: { repos: [repo('api', 2, 'ACME-79'), repo('web', 1, 'ACME-79')], title: 'Count the rows' }, fetch: { repos: [repo('api', 2, 'ACME-79'), repo('web', 1, 'ACME-79')], title: 'Count the rows' } },
  };
  // w132g: spaces whose ticket the board lists with its repos, the cards the dialog opens on before
  // any status is read; a cold read (each held 2s, by the case) of a repo turning behind, and the
  // fetch answering first
  const B90 = '/home/me/ws/ACME-90', B91 = '/home/me/ws/ACME-91';
  STATUS[B90] = { kept: { repos: [real('api', 0, 'ACME-90'), real('web', 1, 'ACME-90')], title: 'Read it cold' }, fetch: { repos: [real('api', 2, 'ACME-90'), real('web', 1, 'ACME-90')], title: 'Read it cold' } };
  STATUS[B91] = { kept: { repos: [real('api', 1, 'ACME-91'), real('web', 0, 'ACME-91')], title: 'Fetch first' }, fetch: { repos: [real('api', 3, 'ACME-91'), real('web', 2, 'ACME-91')], title: 'Fetch first' } };
  // w132g: a long sentence at a narrow dialog: the line of a repo pushed, with its PR and uncommitted
  // files, once the fetch finds it behind
  const B92 = '/home/me/ws/ACME-92';
  const long = (behind, key) => ({ name: 'api', branch: `me/${key}`, ahead: 3, behind, uncommitted: ['api/a.go', 'api/b.go'], pushed: true, pr: 'https://github.com/acme/api/pull/12',
    offers: [{ strategy: 'rebase', push: 'force' }, { strategy: 'squash', push: 'force' }, { strategy: 'merge', push: 'push' }, { strategy: 'skip' }], default: behind ? 'rebase' : 'skip' });
  STATUS[B92] = { kept: { repos: [long(0, 'ACME-92'), real('web', 1, 'ACME-92')], title: 'Say it all' }, fetch: { repos: [long(7, 'ACME-92'), real('web', 4, 'ACME-92')], title: 'Say it all' } };
  // w132h: the W132 walk's api at 412 wide: two ahead, two behind, never pushed, offered all four
  // strategies; its facts longer than its card, its strategies' row too
  const B93 = '/home/me/ws/ACME-93';
  const four = (behind, key) => ({ name: 'api', branch: `me/${key}`, ahead: 2, behind, uncommitted: [], pushed: false,
    offers: [{ strategy: 'rebase' }, { strategy: 'squash' }, { strategy: 'merge' }, { strategy: 'skip' }], default: 'merge' });
  STATUS[B93] = { kept: { repos: [four(2, 'ACME-93'), real('web', 1, 'ACME-93')], title: 'Fit the card' }, fetch: { repos: [four(2, 'ACME-93'), real('web', 1, 'ACME-93')], title: 'Fit the card' } };
  // w132i: an api pushed, a file uncommitted, offered all four strategies and Push when done, beside a
  // web up to date, its choices off with why, origin main not fetched there
  const B94 = '/home/me/ws/ACME-94';
  const tipped = key => ({ ...four(2, key), uncommitted: ['api/a.go'], pushed: true,
    offers: [{ strategy: 'rebase', push: 'force' }, { strategy: 'squash', push: 'force' }, { strategy: 'merge', push: 'push' }, { strategy: 'skip' }] });
  STATUS[B94] = { kept: { repos: [tipped('ACME-94'), real('web', 0, 'ACME-94')], title: 'Tip the card' }, fetch: { repos: [tipped('ACME-94'), { ...real('web', 0, 'ACME-94'), fetchError: 'timed out' }], title: 'Tip the card' } };
  // w133a: a cold read whose api is behind (its pick live) beside a web up to date (Skip picked, off)
  const B95 = '/home/me/ws/ACME-95';
  STATUS[B95] = { kept: { repos: [real('api', 2, 'ACME-95'), real('web', 0, 'ACME-95')], title: 'Dim the pick' }, fetch: { repos: [real('api', 2, 'ACME-95'), real('web', 0, 'ACME-95')], title: 'Dim the pick' } };
  const BOARD = [['ACME-90', B90, 'Read it cold'], ['ACME-91', B91, 'Fetch first'], ['ACME-92', B92, 'Say it all'], ['ACME-93', B93, 'Fit the card'], ['ACME-94', B94, 'Tip the card'], ['ACME-95', B95, 'Dim the pick']].map(([key, path, title]) => ({ key, title, status: 'implementing', space: { path, exists: true },
    repos: ['web', 'api'].map(name => ({ name, branch: `me/${key}`, worktreeExists: true, inSpace: true })) }));
  const gates = {}, asked = [];
  const inner = window.fetch;
  window.fetch = async (url, opts = {}) => {
    const u = new URL(String(url), 'http://workbench.test'), space = u.searchParams.get('workspace');
    if (u.pathname === '/api/dashboard') {
      const r = await inner(url, opts), j = await r.json();
      return new Response(JSON.stringify({ ...j, tickets: [...(j.tickets || []), ...BOARD] }), { status: r.status, headers: { 'Content-Type': 'application/json' } });
    }
    if (u.pathname === '/api/workspace/main-status' && STATUS[space]) {
      const which = u.searchParams.get('fetch') === '0' ? 'kept' : 'fetch';
      asked.push(which);
      await new Promise(go => { gates[space + ' ' + which] = go; });
      return new Response(JSON.stringify(STATUS[space][which]), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return inner(url, opts);
  };
  const release = (space, which) => { const go = gates[space + ' ' + which]; delete gates[space + ' ' + which]; if (go) go(); return !!go; };

  const dlg = () => q('.pm-dialog');
  const names = () => qa('.pm-dialog .pm-row .pm-name').map(words);
  const sub = () => words(q('.pm-dialog .wm-sub') || q('.pm-dialog .dc-title'));
  const pullIn = () => qa('.pm-dialog button').find(b => /^Pull in/.test(words(b)));
  const held = () => !!dlg() && q('.pm-dialog .pm-repos').getAttribute('data-ld-bar') === 'on';
  const spinning = () => !!q('.pm-dialog .pm-repos > .ld-spin');
  // watch records the dialog's heights from its first: read (a forced layout) on every change to the
  // page's DOM, not on frames, which virtual time may not draw between the answers; and every height
  // motion asked of it (CB.motion.resize, the modal's ease to new content) as [from, to], its first
  // frame's height and its last's: asked whether or not it plays (run.mjs's Chrome reduces motion).
  function watch() {
    const heights = [], motions = [], sample = () => { const d = dlg(); if (d) heights.push(Math.round(d.getBoundingClientRect().height)); };
    const mo = new MutationObserver(sample), resize = CB.motion.resize;
    mo.observe(document.body, { childList: true, subtree: true, attributes: true, characterData: true });
    CB.motion.resize = (el, mutate, opts = {}) => {
      const made = resize(el, mutate, opts);
      if (el && el.classList && el.classList.contains('pm-dialog') && opts.from) motions.push([Math.round(opts.from.h), Math.round(el.getBoundingClientRect().height)]);
      return made;
    };
    return { heights, motions, stop() { sample(); mo.disconnect(); CB.motion.resize = resize; } };
  }
  const shut = async () => { const c = q('.pm-dialog .btn.cancel'); if (c) c.click(); await until(() => !dlg(), 3000, 'the dialog closes'); };

  addEventListener('DOMContentLoaded', async () => {
    try {
      await until(() => READY && S.pid === 'acme-12', 20000, 'the app ready');
      const records = () => (CB.activity && CB.activity.all ? CB.activity.all().length : 0);
      const before = records();

      await part(async () => {
        CB.pullMain.open(A77);
        await until(() => asked.includes('kept') && asked.includes('fetch'), 3000, 'the dialog asks for both');
        check('it asks for the kept status and the fetch together, and opens on neither until one answers: no dialog, no spinner (L-3)', [[...asked].sort(), !!dlg(), spinning()], [['fetch', 'kept'], false, false]);
        release(A77, 'kept');
        await until(() => names().length > 0, 3000, 'the kept rows');
        await until(() => held(), 3000, 'the loading bar');
        check('the kept status shows at once, its rows held under the loading bar, Pull in off, its title in the subtitle',
          [names(), held(), !!pullIn() && pullIn().disabled, sub().includes('Tidy the export'), spinning()], [['api'], true, true, true, false]);
        release(A77, 'fetch');
        await until(() => names().length === 2 && !held(), 5000, 'the fetched rows, the bar off');
        check('the fetch\'s answer replaces the kept rows; the bar goes and Pull in comes on', [names(), held(), pullIn().disabled], [['api', 'web'], false, false]);
        await shut();
      });

      await part(async () => {
        asked.length = 0;
        CB.pullMain.open(A77);
        await until(() => !!dlg() && asked.includes('fetch'), 3000, 'the second look asks');
        const first = names();
        await until(() => held(), 3000, 'the bar over the kept rows');
        check('opened again, it stands at once on what the fetch read, held, its subtitle too, and asks no kept status', [first, held(), sub().includes('Tidy the export'), [...asked]], [['api', 'web'], true, true, ['fetch']]);
        release(A77, 'fetch');
        await until(() => !held() && !pullIn().disabled, 5000, 'the second fetch');
        await shut();
      });

      await part(async () => {
        // forced: the fetch answers before the kept status; the kept one, late, changes nothing. The
        // fetch's rows are the first the dialog is laid out on: no spinner drawn, no height motion from
        // it (W132 walk: 163 -> 405)
        asked.length = 0;
        const w = watch();
        CB.pullMain.open(A78);
        await until(() => asked.length === 2, 3000, 'ACME-78 asks for both');
        release(A78, 'fetch');
        await until(() => names().length === 1 && !pullIn().disabled, 5000, 'the fetched row');
        release(A78, 'kept');
        await sleep(300);
        check('forced: the fetch answers first; the kept status answering late changes nothing: the fetched row, no bar, Pull in on', [names(), held(), pullIn().disabled, sub().includes('Name the queue')], [['api'], false, false, true]);
        w.stop();
        check('w132f, fetch first: the dialog is first laid out on the fetched rows: 1 distinct height over the open, no height motion',
          [[...new Set(w.heights)], w.heights.length > 1, w.motions], [[w.heights[w.heights.length - 1]], true, []]);
        await shut();
      });

      await part(async () => {
        // L-3: opened for a workspace the page has not shown, main behind: the dialog's every height,
        // from the first it is drawn at to the fetch's answer, is one (watch).
        asked.length = 0;
        const w = watch();
        CB.pullMain.open(A79);
        await until(() => asked.length === 2, 3000, 'ACME-79 asks for both');
        release(A79, 'kept');
        await until(() => held() && names().length === 2, 3000, 'the kept rows held');
        release(A79, 'fetch');
        await until(() => !held() && !pullIn().disabled, 5000, 'the fetched rows');
        w.stop();
        check('L-3: Pull in latest main for a workspace not shown yet opens at its final height: 1 distinct dialog height over the open, no height motion',
          [[...new Set(w.heights)], w.heights.length > 1, w.motions], [[w.heights[w.heights.length - 1]], true, []]);
        await shut();
      });

      await part(async () => {
        // w132f, kept first: the kept rows, then the fetch's with other counts: its answer changes
        // words in place, not the dialog's height
        asked.length = 0;
        const w = watch(), behind = () => qa('.pm-dialog .pm-facts').map(f => words(f).split(' · ').find(x => /behind/.test(x)));
        CB.pullMain.open(A81);
        await until(() => asked.length === 2, 3000, 'ACME-81 asks for both');
        release(A81, 'kept');
        await until(() => held() && names().length === 2, 3000, 'the kept rows held');
        const kept = behind();
        release(A81, 'fetch');
        await until(() => !held() && !pullIn().disabled, 5000, 'the fetched rows');
        w.stop();
        check('w132f, kept then fetched with other counts: the counts change in place; 1 distinct height over the open, no height motion',
          [kept, behind(), [...new Set(w.heights)], w.motions], [['1 behind', '1 behind'], ['4 behind', '12 behind'], [w.heights[w.heights.length - 1]], []]);
        await shut();
      });

      // w132f, kept first, then a fetch that finds a repo the kept status had up to date behind: every repo
      // has its card from the first, the fetch turning one's choices on and its words: 1 height
      const flip = async (space, label) => {
        asked.length = 0;
        const w = watch(), offOf = n => { const r = qa('.pm-dialog .pm-row').find(x => words(x.querySelector('.pm-name')) === n); return r ? [...r.querySelectorAll('.pm-seg input')].every(i => i.disabled) : null; };
        CB.pullMain.open(space);
        await until(() => asked.length === 2, 3000, `${label} asks for both`);
        release(space, 'kept');
        await until(() => held() && names().length === 2, 3000, `${label}: the kept rows held`);
        release(space, 'fetch');
        await until(() => !held() && !pullIn().disabled, 5000, `${label}: the fetched rows`);
        w.stop();
        const out = [names(), offOf('api'), [...new Set(w.heights)], w.motions];
        await shut();
        return { out, last: w.heights[w.heights.length - 1] };
      };
      await part(async () => {
        const a = await flip(A82, 'ACME-82');
        check('w132f, kept then fetched, a repo up to date turning behind: its card from the first, its choices on once fetched; 1 distinct height, no height motion',
          a.out, [['api', 'web'], false, [a.last], []]);
        const b = await flip(A83, 'ACME-83');
        check('w132f, kept with every repo up to date, then one behind: the same cards, 1 distinct height, no height motion', b.out, [['api', 'web'], false, [b.last], []]);
      });

      await part(async () => {
        // w132f: every repo up to date, fetched too: a card each, its choices off with why; Pull in
        // shows, off, saying every repo is already up to date
        asked.length = 0;
        CB.pullMain.open(A84);
        await until(() => asked.length === 2, 3000, 'ACME-84 asks for both');
        release(A84, 'kept');
        release(A84, 'fetch');
        await until(() => !!dlg() && !held() && names().length === 2, 5000, 'ACME-84 fetched');
        await sleep(50);
        const b = pullIn();
        check('w132f, every repo up to date: a card each, its choices off with why; Pull in shown, off, saying every repo is already up to date',
          [names(), qa('.pm-dialog .pm-seg input').every(i => i.disabled), [...new Set(qa('.pm-dialog .pm-seg label').map(l => l.title))], !!b && b.checkVisibility(), b && b.disabled, b && b.title, words(q('.pm-dialog .pm-note'))],
          [['api', 'web'], true, ['Already up to date with origin/main: nothing to pull in'], true, true, 'Every repo is already up to date: nothing to pull in', 'Every repo is up to date with origin/main: nothing to pull in.']);
        await shut();
      });

      // w132g: the dialog opens on the click, in its task, on a card per repo the board names, reading;
      // the kept status and the fetch fill them in place: one height from the first, whichever answers
      // first and however long they take
      const facts = () => qa('.pm-dialog .pm-facts').map(words);
      await part(async () => {
        await CB.dash.refresh();
        asked.length = 0;
        const w = watch();
        CB.pullMain.open(B90);
        const inTask = !!dlg();
        await until(() => asked.length === 2, 3000, 'ACME-90 asks for both');
        await sleep(2000);
        const b = pullIn(), reading = [names(), facts(), qa('.pm-dialog .pm-seg input').every(i => i.disabled), b ? b.disabled : null, b ? b.title : null, words(q('.pm-dialog .pm-note'))];
        release(B90, 'kept');
        await until(() => held() && !facts().some(f => /Reading/.test(f)), 3000, 'ACME-90: the kept rows held');
        release(B90, 'fetch');
        await until(() => !held() && !!pullIn() && !pullIn().disabled, 5000, 'ACME-90: the fetched rows');
        w.stop();
        check('w132g, cold: in the DOM in the click\'s task, on a card per repo the board names, reading, its choices and Pull in off with why',
          [inTask, ...reading], [true, ['api', 'web'], ['Reading it against origin/main…', 'Reading it against origin/main…'], true, true, 'Reading the repos against origin/main',
            'Reading each repo against origin/main: the cards fill in as it answers.']);
        check('w132g, cold, held 2s, then the kept status (a repo up to date) and the fetch (it behind): filled in place, 1 distinct height from the first, no height motion',
          [names(), [...new Set(w.heights)], w.heights.length > 3, w.motions], [['api', 'web'], [w.heights[0]], true, []]);
        await shut();
      });
      await part(async () => {
        asked.length = 0;
        const w = watch();
        CB.pullMain.open(B91);
        const inTask = !!dlg();
        await until(() => asked.length === 2, 3000, 'ACME-91 asks for both');
        release(B91, 'fetch');
        await until(() => !held() && !!pullIn() && !pullIn().disabled, 5000, 'ACME-91: the fetched rows');
        release(B91, 'kept');
        await sleep(300);
        w.stop();
        check('w132g, the fetch answering first, the kept status late: in the DOM in the click\'s task, filled in place, the late kept status changing nothing; 1 distinct height, no height motion',
          [inTask, names(), facts().map(f => f.split(' · ')[1]), [...new Set(w.heights)], w.heights.length > 2, w.motions], [true, ['api', 'web'], ['3 behind', '2 behind'], [w.heights[0]], true, []]);
        await shut();
      });

      await part(async () => {
        // w132g: at a narrow dialog a card's line and the note take three lines and more: each keeps its
        // two, cut, its whole words in its tooltip; one height throughout
        asked.length = 0;
        CB.pullMain.open(B92);
        dlg().style.width = dlg().style.maxWidth = dlg().style.minWidth = '400px';
        const w = watch();
        await until(() => asked.length === 2, 3000, 'ACME-92 asks for both');
        release(B92, 'kept');
        await until(() => held() && !facts().some(f => /Reading/.test(f)), 3000, 'ACME-92: the kept rows held');
        release(B92, 'fetch');
        await until(() => !held() && !!pullIn() && !pullIn().disabled, 5000, 'ACME-92: the fetched rows');
        await new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)));
        w.stop();
        const line = qa('.pm-dialog .pm-line')[0], note = q('.pm-dialog .pm-note'), lh = el => parseFloat(getComputedStyle(el).lineHeight);
        const lines = el => Math.round(el.getBoundingClientRect().height / lh(el)), whole = el => el.scrollHeight > el.clientHeight + 1;
        check('w132g, narrow: a card\'s line of three lines and more keeps its two, cut, its whole sentence its tooltip; the note too, before what its tooltip says',
          [lines(line), whole(line), line.title === line.textContent, /^Rebases 3 commits onto origin\/main \(7 behind\).*PR #12/.test(line.title), lines(note), whole(note), note.title.startsWith(note.textContent + '\n\n')],
          [2, true, true, true, 2, true, true]);
        check('w132h, narrow: Push when done\'s words cut with a "…" drawn where they are cut', getComputedStyle(q('.pm-dialog .pm-push-label')).textOverflow, 'ellipsis');
        check('w132g, narrow, kept then fetched: 1 distinct height, no height motion', [[...new Set(w.heights)], w.heights.length > 2, w.motions], [[w.heights[0]], true, []]);
        await shut();
      });

      await part(async () => {
        // w132h: at the widths the dialog takes at 412, 380 and 360 wide (the room, 16px short of the
        // window), a card's facts end in a "…" drawn after a whole word, their words whole in its
        // tooltip; every card's strategies' row stays inside it, on one line, in short words on every
        // card at once where one card's whole words run past it, their whole words in their tooltip;
        // the cards one height, the dialog one height while it fills; back at its own width, whole words
        asked.length = 0;
        CB.pullMain.open(B93);
        const d = dlg(), size = px => { d.style.width = d.style.maxWidth = d.style.minWidth = px ? `${px}px` : ''; };
        size(396);
        const w = watch();
        await until(() => asked.length === 2, 3000, 'ACME-93 asks for both');
        release(B93, 'kept');
        await until(() => held() && !facts().some(f => /Reading/.test(f)), 3000, 'ACME-93: the kept rows held');
        release(B93, 'fetch');
        await until(() => !held() && !!pullIn() && !pullIn().disabled, 5000, 'ACME-93: the fetched rows');
        const settle = async () => { await new Promise(r => requestAnimationFrame(() => setTimeout(r, 0))); await until(() => !window.wordclip || wordclip.settled(d), 3000, 'the rows fitted'); };
        await settle();
        w.stop();
        check('w132h, kept then fetched at 412 wide: 1 distinct height, no height motion', [[...new Set(w.heights)], w.heights.length > 2, w.motions], [[w.heights[0]], true, []]);
        // drawn is what a one-line row draws: its letters left of its line's end, which its float (wordclip)
        // narrows, less the "…" where one is drawn (text-overflow: ellipsis); a clipped row draws every
        // letter left of its content box's edge
        const drawn = el => {
          const cs = getComputedStyle(el), box = el.getBoundingClientRect(), right = box.right - parseFloat(cs.paddingRight) - parseFloat(cs.borderRightWidth);
          const dots = Object.assign(document.createElement('span'), { textContent: '…' });
          dots.style.cssText = `position:absolute;visibility:hidden;white-space:pre;font:${cs.font}`;
          document.body.append(dots);
          const dw = dots.getBoundingClientRect().width;
          dots.remove();
          const ellipsis = cs.textOverflow === 'ellipsis', end = ellipsis ? right - (parseFloat(getComputedStyle(el, '::before').width) || 0) - dw : right;
          const t = el.firstChild, r = document.createRange();
          let n = 0;
          for (let i = 1; i <= t.data.length; i++) { r.setStart(t, i - 1); r.setEnd(t, i); if (r.getBoundingClientRect().right <= end + 0.5) n = i; else break; }
          return { text: t.data.slice(0, n), rest: t.data.slice(n), ellipsis: ellipsis && n < t.data.length };
        };
        const card = n => qa('.pm-dialog .pm-row').find(x => words(x.querySelector('.pm-name')) === n);
        const inside = row => {
          const cs = getComputedStyle(row), r = row.getBoundingClientRect(), edge = r.right - parseFloat(cs.paddingRight) - parseFloat(cs.borderRightWidth), c = row.querySelector('.pm-choice'), seg = row.querySelector('.pm-seg');
          return Math.max(c.getBoundingClientRect().right, seg.getBoundingClientRect().right) <= edge + 0.5 && c.scrollWidth <= c.clientWidth + 1 && seg.getBoundingClientRect().height < 2 * seg.querySelector('label').getBoundingClientRect().height;
        };
        const pill = (row, v) => row.querySelector(`.pm-seg input[value="${v}"]`).closest('label');
        const shownOf = l => [...l.querySelectorAll('span')].filter(x => x.checkVisibility()).map(words).join('');
        for (const width of [396, 364, 344]) {
          size(width);
          await settle();
          const api = card('api'), f = api.querySelector('.pm-facts'), cut = drawn(f);
          check(`w132h, ${width + 16} wide: api's facts cut after a whole word, a "…" drawn after it, their whole words its tooltip`,
            [words(f), cut.ellipsis, /\S$/.test(cut.text) && /^[\s·,;:.]/.test(cut.rest), f.title.startsWith(f.textContent)], ['2 ahead · 2 behind · nothing uncommitted · never pushed', true, true, true]);
          const squash = pill(api, 'squash');
          check(`w132h, ${width + 16} wide: every card's strategies' row inside its card on one line; Rebase into one commit in short words, whole in its tooltip; the cards one height`,
            [qa('.pm-dialog .pm-row').map(inside), shownOf(squash), squash.title.split('\n\n')[0], [...new Set(qa('.pm-dialog .pm-row').map(x => Math.round(x.getBoundingClientRect().height)))].length],
            [[true, true], 'One commit', 'Rebase into one commit', 1]);
        }
        size(0);
        await settle();
        const squash = pill(card('api'), 'squash');
        check('w132h, at the dialog\'s own width: the strategies\' whole words, inside the card, the tooltip what it does',
          [qa('.pm-dialog .pm-row').map(inside), shownOf(squash), squash.title.startsWith('Rebase, then squash')],
          [[true, true], 'Rebase into one commit', true]);
        await shut();
      });

      await part(async () => {
        // w132i: every tooltip of a card shows in the app's popover (tips.js), never the browser's own:
        // a pill on, a pill in short words (its whole words first), a pill off (the pointer on its group,
        // as an off option lets it through: its why), a card's facts and its line cut short (their whole words)
        asked.length = 0;
        CB.pullMain.open(B94);
        const d = dlg();
        d.style.width = d.style.maxWidth = d.style.minWidth = '344px';
        await until(() => asked.length === 2, 3000, 'ACME-94 asks for both');
        release(B94, 'kept');
        release(B94, 'fetch');
        await until(() => !held() && !!pullIn() && !pullIn().disabled, 5000, 'ACME-94: the fetched rows');
        await new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)));
        await until(() => !window.wordclip || wordclip.settled(d), 3000, 'the rows fitted');
        const card = n => qa('.pm-dialog .pm-row').find(x => words(x.querySelector('.pm-name')) === n);
        const pill = (row, v) => row.querySelector(`.pm-seg input[value="${v}"]`).closest('label');
        // rest puts the pointer on what is under el's middle, as a hover does, and reads the popover after the rest
        const rest = async el => {
          CB.tips.restore();
          const r = el.getBoundingClientRect(), hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
          hit.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: document.body }));
          await sleep(tiputil.DELAY + 150);
          const p = q('#pop'), took = CB.tips.current();
          return { took: took === el ? 'it' : took ? took.className : null, pop: p && !p.classList.contains('hidden') ? p.innerText : null };
        };
        const api = card('api'), web = card('web'), on = await rest(pill(api, 'rebase')), short = await rest(pill(api, 'squash'));
        const off = await rest(pill(web, 'rebase'));
        const facts = api.querySelector('.pm-facts'), cutFacts = !!facts.title, f = await rest(facts);
        const line = api.querySelector('.pm-line'), cutLine = !!line.title, l = await rest(line);
        const push = api.querySelector('.pm-push'), pu = await rest(push);
        const warn = web.querySelector('.pm-warn'), cutWarn = !!warn.title, wa = await rest(warn);
        const note = q('.pm-dialog .pm-note'), cutNote = note.title.startsWith(note.textContent + '\n\n'), no = await rest(note);
        CB.tips.restore();
        check('w132i: a pill on, a pill in short words, a pill off (on its group) show their tooltip in the app\'s popover',
          [on, short, off.took === 'it' ? 'the pill' : off.took, off.pop],
          [{ took: 'it', pop: wbutil.STRATEGIES.rebase[1] }, { took: 'it', pop: `Rebase into one commit\n\n${wbutil.STRATEGIES.squash[1]}` }, 'pm-seg tip-host', 'Already up to date with origin/main: nothing to pull in']);
        check('w132i: a card\'s facts cut short (their whole words, then its uncommitted file), its line cut short and its Push when done show their tooltip in the app\'s popover',
          [cutFacts, f.took, f.pop, cutLine, l.took, l.pop, pu.took, !!pu.pop && pu.pop.endsWith('Push once the checks pass')],
          [true, 'it', `${facts.textContent}\n\napi/a.go`, true, 'it', words(line), 'it', true]);
        check('w132i: a failed fetch\'s words and the note cut short show their whole words in the app\'s popover, the note\'s before what it types',
          [cutWarn, wa.took, wa.pop, cutNote, no.took, !!no.pop && no.pop.startsWith(note.textContent + '\n\n')], [true, 'it', warn.textContent, true, 'it', true]);
        await shut();
      });

      await part(async () => {
        // w133a: a picked option that is off reads off, as its unpicked off siblings do (no fill, no
        // ring, the disabled text, no pointer): Skip on a card still reading and on a repo up to date. A
        // live pick keeps its look: LIVE is the base's computed look of api's picked Rebase.
        const LIVE = ['rgb(255, 255, 255)', 'color(srgb 1 1 1 / 0.08)', 'color(srgb 1 1 1 / 0.17) 0px 0px 0px 1px inset', '1', 'auto'];
        const look = l => { const c = getComputedStyle(l); return [c.color, c.backgroundColor, c.boxShadow, c.opacity, c.pointerEvents]; };
        const card = n => qa('.pm-dialog .pm-row').find(x => words(x.querySelector('.pm-name')) === n);
        const pill = (row, v) => row.querySelector(`.pm-seg input[value="${v}"]`).closest('label');
        await CB.dash.refresh();
        asked.length = 0;
        CB.pullMain.open(B95);
        await until(() => asked.length === 2 && names().length === 2, 3000, 'ACME-95 asks for both, on its reading cards');
        const reading = ['api', 'web'].map(n => { const l = pill(card(n), 'skip'); return [l.querySelector('input').checked, look(l)]; });
        release(B95, 'kept');
        release(B95, 'fetch');
        await until(() => !held() && !!pullIn() && !pullIn().disabled, 5000, 'ACME-95: the fetched rows');
        const api = card('api'), web = card('web'), off = look(pill(web, 'rebase'));
        const picked = r => r.querySelector('.pm-seg input:checked').value;
        check('w133a: a card still reading has Skip picked and off; it reads as an unpicked off option does', reading, [[true, off], [true, off]]);
        check('w133a: a repo up to date has Skip picked and off; it reads as its unpicked off options do',
          [picked(web), pill(web, 'skip').querySelector('input').disabled, look(pill(web, 'skip')), look(pill(web, 'merge'))], ['skip', true, off, off]);
        check('w133a: a live pick keeps its look (the base\'s), unlike an off one', [picked(api), look(pill(api, 'rebase')), String(look(pill(api, 'rebase'))) !== String(off)], ['rebase', LIVE, true]);
        await shut();
      });

      check('Not a job: the dialog\'s reads leave no activity record', records(), before);
      check('no uncaught errors', window.ERRORS || [], []);
    } catch (e) { OUT.error = String(e && e.stack || e); }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT);
  });
})();
