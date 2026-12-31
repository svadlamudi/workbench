'use strict';
// roundscases.js: the browser test of the review's rounds, run in rounds.html (run.mjs). The Rounds
// pane (D42): the strip offers it once the review loads, titled with its rounds; shown at 404px it
// draws the convergence head and a block per round, newest first, that never folds: the outcome bar
// on one shared scale with its label line, the change after it, its checks, and "not recorded" for
// what an old round lacks; a failed round's red glyph, chips and failing check; the drill-in: a
// click or Enter pushes the round's detail under a back line, a failed round on Checks with its
// output open, Note the hand-off note in full, Comments what came of each, Changes the files and
// the commits; Esc closes an open row, then goes back with the list's scroll and cursor restored,
// ← → step rounds keeping the view chip, J / K move inside, Backspace is no back key; a live round;
// maximized and docked bottom it splits (list | note | bar and chips) and nothing runs off the
// edge at any width; the Changes view's round text opens the pane; Alt+6 hides it. The
// Changes view's round picker: it offers the rounds with snapshots; a round picked lists its files;
// one opens in the review tab as the two rounds hold it, read-only, the round's comment in place;
// Working changes goes back; a file of the Rounds tab shows its round in the Changes view. It writes
// {cases: [{label, ok, got, want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(50); } return true; }
  const q = s => document.querySelector(s);
  const qa = s => [...document.querySelectorAll(s)];
  const words = el => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
  const strip = () => q('#rstrip [data-rtool="rounds"]');
  const pane = () => q('#rpRounds');
  const key = (el, k, more = {}) => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...more }));
  // r16: the rail's tiles grew (a 76px rail, 62 before), so at 1280 the left slot gives 40px, by a
  // drag of its edge as the user would, for the right slot to reach the medium tier's widths asked
  const leftTo = px => { const h = q('#splitSide'), x = h.getBoundingClientRect().left; h.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, clientX: x })); dispatchEvent(new MouseEvent('mousemove', { clientX: x - (q('#sidebar').offsetWidth - px) })); dispatchEvent(new MouseEvent('mouseup')); };
  const width = async w => { leftTo(200); setRightWidth(w); dispatchEvent(new Event('resize')); await sleep(400); };
  // spill names what runs past the pane's edges: nothing may
  const spill = () => {
    const pr = pane().getBoundingClientRect();
    return qa('#rpRounds *').filter(el => el.offsetParent && !el.closest('.rd-tout')).filter(el => { const r = el.getBoundingClientRect(); return r.width > 0 && (r.right > pr.right + 1 || r.left < pr.left - 1); }).map(el => String(el.className || el.tagName)).slice(0, 5);
  };
  // manyRounds gives the review n rounds, the first two with comments, the rest with none.
  async function manyRounds(n) {
    const hourMs = 3600e3, t0 = Date.now(), at = h => new Date(t0 - h * hourMs).toISOString();
    REVIEW.comments = REVIEW.comments.filter(c => c.id !== 'c4');
    REVIEW.rounds = Array.from({ length: n }, (_, i) => ({ n: i + 1, verdict: 'changes', submitted: at(n + 20 - i), summary: '', comments: i === 0 ? ['c1'] : i === 1 ? ['c2', 'c3'] : [], feedback: '', delivered: 'typed', deliveredAt: at(n + 19 - i),
      outcome: { text: 'Done.', at: at(n + 18.5 - i), results: [] }, ...(i === 35 ? { prFeedback: ['gh-review-1'] } : {}) }));
    await CB.reviews.load(ROUNDS.SPACE);
    CB.panes.show('rounds');
    await sleep(600);
  }
  addEventListener('DOMContentLoaded', async () => {
    try {
      const { SPACE } = ROUNDS;
      // every diff of rounds goes through the one shared read (perf-r21 item 1): the asks it saw, from
      // the boot on (the chip's count reads round 2's change as the inventory lands, answerFiles)
      // reads are those of them still out: a check of what a read brings waits for its answer, not for
      // a timer, as virtual time runs far ahead of a read held up under load (prs-back)
      const shared = [], sharedRead = CB.reviews.roundChanges, reads = new Set();
      CB.reviews.roundChanges = (ws, from, to, o) => { shared.push(`${from}-${to}`); const p = sharedRead(ws, from, to, o); reads.add(p); p.finally(() => reads.delete(p)); return p; };
      const answered = async () => { while (reads.size) await Promise.all([...reads]); };
      await until(() => READY && S.pid === 'acme-12' && !!CB.reviews.state(SPACE));
      await until(() => !strip().classList.contains('hidden'));
      check('the strip offers the tab, titled with the rounds', [strip().classList.contains('hidden'), strip().title], [false, wbutil.keyTip('Rounds: 2 (Alt+6)')]);

      CB.rp.show('rounds');
      // both rows drawn and round 2's change read up to now (:116), which the rows themselves never show
      await until(() => qa('#rpRounds .rd-rb').length === 2 && shared.includes('2-now'));
      if (WIDE) {
        const rd = () => q('#rpRounds .pa.rd');
        const held = async name => { dispatchEvent(new Event('resize')); await sleep(500); check(wide.label(name), wide.cut(rd()), []); };
        CB.panes.maximize('right', true);
        await until(() => { dispatchEvent(new Event('resize')); return rd().dataset.tier === 'wide'; }, 5000);
        await held('Rounds, two rounds');
        await manyRounds(41);
        await held('Rounds, 41 rounds');
        check('41 rounds maximized: every column is drawn, the newest last, and the reading is whole', [qa('#rpRounds .rd-conv.big > span').length, words(q('#rpRounds .rd-conv.big > span:last-of-type u')), qa('#rpRounds .rd-gap').length, q('#rpRounds .rd-conv.big > div').getBoundingClientRect().right <= rd().getBoundingClientRect().right],
          [41, 'R41', 0, true]);
        q('#rpRounds .rd-rb[data-id="35"]').click();
        await held('Rounds, a round with no comments picked');
        check('a round with no comments keeps no column for them: the note has the width (N-P7)', [qa('#rpRounds .rd-ctx').length, q('#rpRounds .rd-dcol').getBoundingClientRect().right >= rd().getBoundingClientRect().right - 2], [0, true]);
        check('its detail says "no comments" once, in words: no empty bar above them', [qa('#rpRounds .rd-band .rd-zero').length, /no comments/.test(q('#rpRounds .rd-band').textContent)], [0, true]);
        q('#rpRounds .rd-rb[data-id="36"]').click();
        await held('Rounds, a PR feedback round picked');
        check('a PR feedback round that carried one review says what it sent, in its row and its detail, never "no comments"',
          [/PR feedback · 1 sent$/.test(q('#rpRounds .rd-rb[data-id="36"] .rd-rh .m').textContent), /1 sent from GitHub/.test(q('#rpRounds .rd-band').textContent), /no comments/.test(q('#rpRounds .rd-band').textContent + q('#rpRounds .rd-rb[data-id="36"]').textContent)], [true, true, false]);
        return;
      }
      await width(404);
      const box = el => el.getBoundingClientRect();
      const root = () => q('#rpRounds .pa.rd'), rb = n => q(`#rpRounds .rd-rb[data-id="${n}"]`), view = () => q('#rpRounds .pa-drill');
      const stackOf = el => [...el.querySelectorAll('.pa-stack i')].map(i => [i.className, i.style.flex.split(' ')[0]]);
      check('the convergence head: a column per round, oldest first, and its reading', [qa('#rpRounds .rd-conv > span').map(c => [words(c.querySelector('u')), words(c.querySelector('em'))]), words(q('#rpRounds .rd-conv > div'))],
        [[['R1', '1'], ['R2', '2']], 'Growing+1 since R1']);
      check('the counts are the columns: no arrow sentence beside them, the sequence the picture\'s label', [/→/.test(q('#rpRounds .rd-conv').textContent), q('#rpRounds .rd-conv').getAttribute('aria-label')], [false, '1 → 2 comments']);
      check('the round being drafted is one line that goes to Comments, then the rounds newest first', [words(q('#rpRounds .rd-drafting')), qa('#rpRounds .rd-rb .rd-rh > b').map(words)], ['Drafting round 3 · 1 draftComments', ['Round 2', 'Round 1']]);
      {
        // a draft left out: the line counts what Send carries, as Comments and the header do
        const d = REVIEW.comments.find(c => c.id === 'c4');
        d.out = true;
        REVIEW.comments.push({ ...d, id: 'c4b', out: false, start: 9, end: 9, body: 'And this one.' });
        await CB.reviews.load(SPACE);
        await until(() => /left out/.test(words(q('#rpRounds .rd-drafting'))), 3000);
        check('with a draft left out the drafting line counts what goes and what is left out', words(q('#rpRounds .rd-drafting .m')), 'Drafting round 3 · 1 going · 1 left out');
        delete d.out;
        REVIEW.comments.splice(REVIEW.comments.findIndex(c => c.id === 'c4b'), 1);
        await CB.reviews.load(SPACE);
        await until(() => words(q('#rpRounds .rd-drafting .m')) === 'Drafting round 3 · 1 draft', 3000);
        // A2-17: open comments of an earlier round go again with Send; the line says so, so it adds up
        // to the header's Send count
        REVIEW.comments.push({ ...d, id: 'c4o', status: 'submitted', round: 1, start: 11, end: 11, body: 'Still open.' });
        await CB.reviews.load(SPACE);
        await until(() => /earlier/.test(words(q('#rpRounds .rd-drafting .m'))), 3000);
        const g = commentsutil.going(CB.reviews.state(SPACE).comments, CB.reviews.state(SPACE));
        check('A2-17: with an earlier round\'s open comment going again, the drafting line says it, and its parts add up to what Send carries',
          [words(q('#rpRounds .rd-drafting .m')), g.all], ['Drafting round 3 · 1 draft + 1 open from earlier rounds', 2]);
        REVIEW.comments.splice(REVIEW.comments.findIndex(c => c.id === 'c4o'), 1);
        await CB.reviews.load(SPACE);
        await until(() => words(q('#rpRounds .rd-drafting .m')) === 'Drafting round 3 · 1 draft', 3000);
      }
      check('it is a link line, not a row that opens a detail', [q('#rpRounds .rd-drafting').tagName, q('#rpRounds .rd-drafting').dataset.rd, q('#rpRounds .rd-drafting').matches('.rd-rb')], ['BUTTON', 'comments', false]);
      check('a round never folds: no chevron, no fold line in the list', [qa('#rpRounds .pa-drill-list details').length, qa('#rpRounds .pa-drill-list [data-rd="fold"]').length], [0, 0]);
      check('round 2, queued: its outcome bar with its label line and why it waits; the usual verdict, the change and passing checks are the detail\'s',
        [rb(2).dataset.st, stackOf(rb(2).querySelector('.rd-bar')), words(rb(2).querySelector('.pa-lbl')), rb(2).querySelectorAll('.rd-dbar, .pa-ck').length, /Changes requested/.test(rb(2).textContent), words(rb(2).querySelector('.rd-queued')), words(rb(2).querySelector('.rd-rh .pa-q'))],
        ['open', [['wait', '2']], '2 queued', 0, false, 'Queued · last try: claude is busy', '']);
      check('a queued round offers Send now beside what it waits for', [words(rb(2).querySelector('.rd-qrow [data-rd="sendnow"]')), rb(2).querySelector('.rd-qrow [data-rd="sendnow"]').dataset.n], ['Send now', '2']);
      // Z7-09: queued behind an agent not registered yet: what it waits for in words (no code, no
      // session id, no "last try"), Send now off with the reason Comments gives
      {
        const was = REVIEW.rounds[1].lastError;
        REVIEW.rounds[1].lastError = 'busy: claude in ACME-12-2 has not registered yet';
        await CB.reviews.load(SPACE, { maxAge: 0 });
        await until(() => /start/.test(words(rb(2).querySelector('.rd-queued'))), 3000);
        const b = rb(2).querySelector('.rd-qrow [data-rd="sendnow"]'), line = words(rb(2).querySelector('.rd-queued'));
        check('Z7-09: behind an agent not registered yet the queued line says so in words, Send now off with why',
          [line, /busy:|ACME-12-2|last try/.test(line), words(b), b.disabled, b.title],
          ['Queued · waits for the agent to start, then goes by itself', false, 'Send now', true, reviewutil.sendNowWhy(REVIEW.rounds[1])]);
        REVIEW.rounds[1].lastError = was;
        await CB.reviews.load(SPACE, { maxAge: 0 });
        await until(() => words(rb(2).querySelector('.rd-queued')) === 'Queued · last try: claude is busy', 3000);
      }
      await answered();
      check('the changes after it were read up to now, through the shared read', [CALLS.filter(c => c.startsWith('GET /api/reviews/rounds/changes?') && c.includes('from=2&to=now')).length > 0, shared.includes('2-now')], [true, true]);
      check('round 1, answered: fixed and the time it took, and nothing that says only "not recorded"',
        [rb(1).dataset.st, stackOf(rb(1).querySelector('.rd-bar')), words(rb(1).querySelector('.pa-lbl')), words(rb(1).querySelector('.rd-rh .pa-q')), rb(1).querySelectorAll('.rd-dbar, .rd-ckrow').length],
        ['ok', [['ok', '1']], '1 fixed', 'took 1h', 0]);
      check('the time a round took says so, in words and in its title', [q('#rpRounds .rd-rb[data-id="1"] .rd-took').title, words(q('#rpRounds .rd-rb[data-id="1"] .rd-took .w'))], ['From the send to the agent\'s answer', 'took']);
      check('the bars share one scale: half the comments, half the bar', [rb(2).querySelector('.rd-bar .pa-stack').style.width, rb(1).querySelector('.rd-bar .pa-stack').style.width], ['100%', '50%']);
      check('no refresh button and no key strip in the pane', [qa('#rpRounds [data-rd="refresh"]').length, typeof CB.rounds.refresh], [0, 'function']);
      check('at 404 nothing runs off the edge', spill(), []);

      // a failed round: the red glyph, the failing chip, the failing check named
      REVIEW.rounds[0].outcome.results = [{ name: 'go test', state: 'fail', summary: '41 passed · 1 failed', took: '14s', output: '--- FAIL: TestExportEmpty (0.02s)\n    export_test.go:88: status = 500, want 200' },
        { name: 'vitest', state: 'pass', summary: '63 passed', took: '9s' }, { name: 'QA', kind: 'qa', state: 'fail', summary: 'empty month: the download fails', took: '2m' }];
      await CB.reviews.load(SPACE);
      await until(() => rb(1).dataset.st === 'fail');
      check('a failed round: the fail glyph, its check chips with the failing ones marked, the failing check named',
        [rb(1).querySelector('.rd-rh .pa-g').dataset.st, [...rb(1).querySelectorAll('.pa-ck')].map(c => [words(c), c.dataset.st]), words(rb(1).querySelector('.rd-failln')), words(q('#rpRounds .rd-conv > div'))],
        ['fail', [['go test', 'fail'], ['vitest', 'ok'], ['QA failed', 'fail']], 'go test: 41 passed · 1 failed', 'Stalled: a check is failing+1 since R1']);

      // the drill-in: a click pushes the round's detail; a failed round opens on Checks
      const list = () => q('#rpRounds .rd-list');
      list().style.maxHeight = '120px';
      list().scrollTop = 40;
      const scrolled = list().scrollTop;
      rb(1).click();
      await until(() => !!view());
      check('the pane draws the one Rounds anatomy (ROUNDS_ANATOMY, the review space\'s too): its list, the detail\'s chips and band', roundsAnatomy(), ROUNDS_ANATOMY);
      const crumb = () => q('#rpRounds .pa-crumb'), chips = () => qa('#rpRounds .pa-drill-bar .pa-fc').map(c => [words(c), c.getAttribute('aria-pressed')]);
      check('a click pushes the round: the list gives way to its detail under a back line', [root().dataset.paDrill, getComputedStyle(q('#rpRounds .pa-drill-list')).display, words(crumb().querySelector('.bk')), words(crumb().querySelector('.nm')), words(crumb().querySelector('.pa-q')),
        [...crumb().querySelectorAll('[data-pa-drill="prev"], [data-pa-drill="next"]')].map(b => b.disabled)], ['push', 'none', 'Rounds', 'Round 1', '1 of 2', [true, false]]);
      check('the detail\'s head is the round\'s outcome once: when and how long, its big bar and counts; no checks (the Checks chip has them), no second convergence',
        [stackOf(view().querySelector('.rd-band .rd-bar.big')), view().querySelector('.rd-band .rd-bar.big .pa-stack').style.width, /^(sent|recorded) .+ · took 1h$/.test(words(view().querySelector('.rd-band .rd-bm'))), view().querySelectorAll('.rd-band .pa-ck, .pa-conv-mini, .rd-band .rd-since').length, Math.round(box(view().querySelector('.rd-band')).height) <= 90],
        [[['ok', '1']], '100%', true, 0, true]);
      check('a failed round opens on Checks, the failing chip marked', chips(), [['Note', 'false'], ['Comments1', 'false'], ['Changes', 'false'], ['Checks3', 'true']]);
      check('its checks: one row each, the failing output open in place', [qa('#rpRounds .rd-ck').map(r => [r.dataset.st, words(r.querySelector('.tp-id')), words(r.querySelector('.tp-tx')), words(r.querySelector('.tp-ev'))]), q('#rpRounds .rd-ck[data-open] .rd-tout').textContent.split('\n')[0]],
        [[['fail', 'go test', '41 passed · 1 failed', '14s'], ['ok', 'vitest', '63 passed', '9s'], ['fail', 'QA', 'empty month: the download fails', '2m']], '--- FAIL: TestExportEmpty (0.02s)']);
      { // W118a: Rounds check rows' words cut where a word ends: the pane is watched (wordclip.js)
        const pn = document.querySelector('#rpRounds'), r = pn && [...pn.querySelectorAll('.tp-tx.wclip')].find(e => e.getClientRects().length && e.getBoundingClientRect().width > 0);
        check('W118a: a Rounds check row too long for it is cut where a word ends ("Name the support…", not "Name the support requ…")',
          r ? await WORDCUT.fill(pn, r, 'Name the support request that asks for the export and the reply it gets when the month has no invoices at all') : 'no row shown', { wclip: true, mid: [], cut: true });
      }
      check('the pushed detail at 404: nothing runs off the edge', spill(), []);

      const chip = id => q(`#rpRounds .pa-drill-bar [data-pa-dv="${id}"]`);
      chip('note').click();
      check('Note is the round\'s hand-off note in full, rendered, with who wrote it and how the round was sent',
        [words(view().querySelector('.rd-dsec .tp-h')).replace(/agent · .*/, 'agent'), words(view().querySelector('.rd-dsec .rd-md')), !!view().querySelector('.rd-dsec .rd-md strong'), qa('#rpRounds .rd-dsec .tp-h').map(words).slice(1).map(t => t.replace('What was sent', '')), /^You sent 1 comment .+ \(everything\)$/.test(words(view().querySelector('.rd-sentl'))), qa('#rpRounds .rd-dsec .pa-kv').length, words(view().querySelector('.rd-yours'))],
        ['Hand-off noteagent', 'api/store.go:4: retried with a loop.', true, ['Your summary', 'Sent'], true, 0, 'First pass: mostly fine.']);
      chip('comments').click();
      const crow = id => q(`#rpRounds .pa-drill .pa-cr[data-id="${id}"]`);
      check('Comments says what came of each, never the thread', [words(view().querySelector('.rd-dsec .tp-h')), words(crow('c1').querySelector('.pa-pl')), words(crow('c1').querySelector('.tp-tx')), words(crow('c1').querySelector('.tp-ev'))],
        ['What came of each commentIn Comments', 'store.go:12', 'Retry on 503 too.', 'fixed']);
      { const c = CB.reviews.state(SPACE).comments.find(x => x.id === 'c1');
        check('a comment\'s row reads the same in Rounds as in Comments (paneutil.leadLine)', words(crow('c1').querySelector('.tp-tx')), paneutil.leadLine(c.body).text); }
      const went = [], openWas = CB.reviews.open;
      CB.reviews.open = (path, id) => { went.push([path.replace(SPACE + '/', ''), id]); return Promise.resolve(true); };
      crow('c1').querySelector('.tp-cr').click();
      await until(() => !!crow('c1').querySelector('.tp-crx'));
      CB.reviews.open = openWas;
      check('a click on a comment goes to its line in the editor and opens it in place with Reopen: no Show in editor button', [went, [...crow('c1').querySelectorAll('.tp-crx .tp-btn')].map(words)], [[['api/store.go', 'c1']], ['Reopen']]);
      check('opened, what came of it is rendered as a comment\'s words are', !!crow('c1').querySelector('.tp-crx .cm-words.cm-md'), true);
      {
        // Reopen goes at once, asking nothing, as the Comments pane's does; its Undo puts the status back
        const updates = [], updateWas = CB.reviews.update;
        CB.reviews.update = (ws, id, patch) => { updates.push([id, patch]); return Promise.resolve({}); };
        crow('c1').querySelector('.tp-crx [data-rd="reopen"]').click();
        const pillOf = text => [...document.querySelectorAll('#toast > .nb:not(.mo-ghost)')].find(t => t.textContent.includes(text));
        await until(() => !!pillOf('Comment reopened'), 3000);
        check('Reopen reopens at once with an Undo, asking nothing', [updates, !!q('.cf-dialog'), !!pillOf('Comment reopened').querySelector('.nb-undo')], [[['c1', { status: 'open' }]], false, true]);
        pillOf('Comment reopened').querySelector('.nb-undo').click();
        await until(() => updates.length === 2, 3000);
        check('its Undo puts back the status it had', updates[1], ['c1', { status: 'resolved' }]);
        CB.reviews.update = updateWas;
      }
      key(document.activeElement, 'Escape');
      check('Esc closes the open row first, the detail staying', [!!crow('c1').querySelector('.tp-crx'), !!view().isConnected && root().dataset.paDrill], [false, 'push']);
      chip('changes').click();
      check('an old round\'s changes say they were not recorded', words(view().querySelector('.rd-dsec .tp-none')), 'Not recorded: this round went out before Workbench kept a snapshot of the code with each round.');

      key(view(), 'ArrowRight');
      await until(() => words(crumb().querySelector('.nm')) === 'Round 2');
      await answered();
      await until(() => qa('#rpRounds .rd-fr[data-rd="file"]').length > 0, 3000, 'round 2\'s changes drawn once read');
      check('→ goes to the round after, keeping the view chip', [words(crumb().querySelector('.pa-q')), chips().find(c => c[1] === 'true')[0], [...crumb().querySelectorAll('[data-pa-drill="prev"], [data-pa-drill="next"]')].map(b => b.disabled)], ['2 of 2', 'Changes2', [false, true]]);
      check('its changes: the files with their counts, the diff of the round, and commits not recorded',
        [qa('#rpRounds .rd-fr[data-rd="file"]').map(f => words(f)), qa('#rpRounds .pa-drill .rd-dsec .tp-btn').map(words), words(qa('#rpRounds .pa-drill .rd-dsec')[1])],
        [['api/store.go+2−1', 'api/backoff.go+1'], ['Open all'], 'CommitsCommits between the rounds: not recorded.']);
      ROUNDS.commits = [{ sha: 'c'.repeat(40), short: '4c1e2a9', subject: 'Back off between tries', at: new Date(Date.now() - 3600e3).toISOString() }];
      CB.rounds.refresh();
      await until(() => !!q('#rpRounds .rd-commit'));
      check('the commits between the rounds, once the server lists them', [words(qa('#rpRounds .pa-drill .rd-dsec')[1].querySelector('.tp-h')), words(q('#rpRounds .rd-commit .rd-fp'))], ['1 commit', '4c1e2a9 · Back off between tries']);
      {
        // TA3: a round mixed with the base's own change is not sized, its Changes chip has no count,
        // and its Changes view says why first, the files folded; a plain merge is said above the files
        ROUNDS.merged = { base: 'origin/main', mixed: true };
        CB.rounds.refresh();
        await until(() => !!q('#rpRounds .pa-drill .rd-merged') && !!q('#rpRounds .pa-fold[data-fold="mixed"]'), 5000);
        const sec = qa('#rpRounds .pa-drill .rd-dsec')[0], band = q('#rpRounds .pa-drill .rd-band .rd-dbar');
        check('a mixed round: not sized, the Changes chip without a count, the sentence first and the files folded, closed',
          [words(band), !!band.querySelector('.pa-diff'), band.querySelector('.rd-unsized').title, words(chip('changes')), sec.children[1].matches('.rd-merged') && words(sec.children[1]), q('#rpRounds .pa-fold[data-fold="mixed"]').open, words(q('#rpRounds .pa-fold[data-fold="mixed"] summary')), CB.rounds.answerFiles(SPACE)],
          ['not sized · origin/main came in', false, '2 files differ between round 2 and now, origin/main\'s among them: they could not be told apart from the ticket\'s', 'Changes', 'origin/main came in between: 2 files differ, its own among them.', false, 'Files2', null]);
        ROUNDS.merged = { base: 'origin/main', files: 6, commits: 2 };
        CB.rounds.refresh();
        await until(() => !q('#rpRounds .pa-fold[data-fold="mixed"]') && /6 files not shown/.test(words(q('#rpRounds .pa-drill .rd-merged'))), 5000);
        const m = q('#rpRounds .pa-drill .rd-merged'), f = q('#rpRounds .pa-drill .rd-fr[data-rd="file"]');
        check('a merge of the base told apart: the sentence above the files, the size the ticket\'s own', [!!(m.compareDocumentPosition(f) & Node.DOCUMENT_POSITION_FOLLOWING), words(chip('changes')), !!q('#rpRounds .pa-drill .rd-band .rd-dbar .pa-diff')], [true, 'Changes2', true]);
        delete ROUNDS.merged;
        CB.rounds.refresh();
        await until(() => !q('#rpRounds .pa-drill .rd-merged'), 5000);
      }
      chip('note').click();
      check('since the round before, in the Note: the comments compared', words(view().querySelector('.rd-since')).replace(/ · change.*/, ''), 'Since round 1: 1 → 2 comments');
      chip('comments').click();
      const opened = [];
      const open = CB.reviews.open;
      CB.reviews.open = (path, id) => { opened.push([path, id]); return Promise.resolve(true); };
      crow('c2').querySelector('.tp-cr').focus();
      key(crow('c2').querySelector('.tp-cr'), 'j');
      check('J moves inside the detail', document.activeElement === crow('c3').querySelector('.tp-cr'), true);
      key(document.activeElement, 'k');
      key(document.activeElement, 'o');
      CB.reviews.open = open;
      check('O shows the comment where it was written', opened, [[SPACE + '/api/store.go', 'c2']]);
      key(view(), 'ArrowLeft');
      await until(() => words(crumb().querySelector('.nm')) === 'Round 1');
      check('← goes to the round before', words(crumb().querySelector('.pa-q')), '1 of 2');
      key(view(), 'Backspace');
      check('Backspace is no back key', !!view().isConnected && root().dataset.paDrill, 'push');
      key(view(), 'Escape');
      await until(() => !root().dataset.paDrill);
      check('Esc goes back: the list as it was scrolled, the cursor on the round opened', [!!q('#rpRounds .pa-drill'), list().scrollTop, document.activeElement === rb(1)], [false, scrolled, true]);
      key(rb(1), 'Enter');
      await until(() => !!q('#rpRounds .pa-drill'));
      check('Enter opens the round too, on the view it was left on', [words(crumb().querySelector('.nm')), chips().find(c => c[1] === 'true')[0]], ['Round 1', 'Comments1']);
      key(q('#rpRounds .pa-drill'), 'Escape');
      list().style.maxHeight = '';

      // a live round: the agent's step, and what is done so far where the note will be
      Object.assign(REVIEW.rounds[1], { delivered: 'typed', deliveredAt: new Date(Date.now() - 120e3).toISOString(), queuedAt: undefined, lastError: '' });
      await CB.reviews.load(SPACE);
      // the ticket here has no agent session: a round delivered and not answered reads stopped, as the
      // header chip does, never "working" with a clock that ticks for ever
      await until(() => rb(2).dataset.st === 'fail');
      check('a round whose agent session is gone reads stopped: no working line, no time so far',
        [roundsutil.roundStats(CB.reviews.state(SPACE), { agent: reviewutil.agentOf(CB.inventory.get(SPACE)) })[0].phase.id, words(rb(2).querySelector('.rd-stopped span:nth-child(2)')), !!rb(2).querySelector('.rd-live'), words(rb(2).querySelector('.pa-lbl')), words(rb(2).querySelector('.rd-rh .pa-q')), CB.pane.summaryOf('rounds')],
        ['stopped', 'The agent stopped before it answered round 2', false, '1 open1 outdated', '', 'Round 2 · agent stopped']);
      // with the agent at work on it (its inventory item says so, as the chip reads it)
      const itemOf = CB.inventory.get;
      CB.inventory.get = p => ({ ...(itemOf(p) || { path: p }), state: 'work', agentWorking: true, step: { word: 'Working', actor: 'agent', tone: 'work', next: '' } });
      CB.emit('inventory', {});
      await until(() => rb(2).dataset.st === 'run');
      check('a live round: the run glyph, its bar part working, the agent\'s step, the time so far', [stackOf(rb(2).querySelector('.rd-bar')), words(rb(2).querySelector('.pa-lbl')), rb(2).querySelectorAll('.rd-live').length, words(rb(2).querySelector('.rd-rh .pa-q'))],
        [[['run', '2']], '2 working', 0, '2m so far']);
      rb(2).click();
      await until(() => !!q('#rpRounds .pa-drill'));
      chip('note').click();
      check('its note is live: the agent\'s step, and what is done so far', [words(view().querySelector('.rd-live span:nth-child(2)')), words(qa('#rpRounds .pa-drill .rd-dsec .tp-h')[1]), qa('#rpRounds .pa-drill .pa-cr').length, !!view().querySelector('.rd-md')],
        ['Agent · working on round 2…', 'So far0 of 2In Comments', 2, false]);
      {
        // MO-panes-3, 4: what is done so far counts, and a comment that joins the live round enters
        CB.motion.reduced(false);
        const c2 = REVIEW.comments.find(c => c.id === 'c2'), r2 = REVIEW.rounds.find(r => r.n === 2), was = c2.resolution;
        c2.resolution = { did: 'Moved it.' };
        REVIEW.comments.push({ ...c2, id: 'c9', resolution: undefined, start: 40, end: 40, body: 'One more for this round.' });
        r2.comments.push('c9');
        await CB.reviews.load(ROUNDS.SPACE);
        await until(() => /^1 of 3/.test(words(q('#rpRounds .pa-drill .rd-hn'))) && !!q('#rpRounds .pa-drill .rd-dsec .pa-row[data-id="c9"]'), 3000);
        check('a live round: the count of what is done counts, already its new number; a comment that joins it enters',
          [words(q('#rpRounds .pa-drill .rd-hn')), q('#rpRounds .pa-drill .rd-hn').getAnimations().length >= 1, q('#rpRounds .pa-drill .rd-dsec .pa-row[data-id="c9"]').getAnimations().length >= 1], ['1 of 3', true, true]);
        document.getAnimations().forEach(a => a.finish());
        CB.motion.reduced(null);
        c2.resolution = was;
        REVIEW.comments.splice(REVIEW.comments.findIndex(c => c.id === 'c9'), 1);
        r2.comments.splice(r2.comments.indexOf('c9'), 1);
        await CB.reviews.load(ROUNDS.SPACE);
        await until(() => /^0 of 2/.test(words(q('#rpRounds .pa-drill .rd-hn'))), 3000);
      }
      key(view(), 'Escape');
      await until(() => !root().dataset.paDrill);

      // pa-scale: the pane's own width and height set its tier
      check('narrow: the tier is the pane\'s own size\'s, the 64px convergence stays, no line and no band, nothing off the edge', [root().dataset.tier === paneutil.tierOf(box(root()).width, box(root()).height) && ['narrow', 'medium'].includes(root().dataset.tier), Math.round(box(q('#rpRounds .rd-conv')).height), getComputedStyle(q('#rpRounds .rd-vl')).display, getComputedStyle(q('#rpRounds > .pa > .rd-vb')).display, spill()], [true, 64, 'none', 'none', []]);
      check('its collapsed line names the newest round and how far it is', CB.pane.summaryOf('rounds'), 'Round 2 · 0 of 2 fixed');
      await width(600);
      rb(2).click();
      await until(() => !!q('#rpRounds .pa-drill'));
      check('medium at 600: the same column with room, still pushed under the back line', [root().dataset.tier, root().dataset.paDrill, getComputedStyle(crumb()).display, spill()], ['medium', 'push', 'flex', []]);
      key(view(), 'Escape');
      await until(() => !root().dataset.paDrill);
      await width(404);

      // wide: maximized, nothing is pushed: a band across the top, then rounds | the picked round | its comments
      CB.panes.maximize('right', true);
      dispatchEvent(new Event('resize'));
      await until(() => root().dataset.paDrill === 'split' && root().dataset.tier === 'wide' && !!q('#rpRounds .rd-vb .rd-conv.big'));
      const cols = () => qa('#rpRounds .pa-drill-col'), vb = () => q('#rpRounds > .pa > .rd-vb');
      check('wide: the band across the top, 96px, is the whole review and nothing of one round: the convergence large with its reading', [Math.round(box(vb()).height), Math.round(box(vb()).width) === Math.round(box(root()).width), vb().querySelectorAll('.rd-bm, .rd-bar, .pa-lbl, .rd-dbar, .pa-ck, .rd-since').length, /→/.test(vb().textContent), !!words(vb().querySelector('.rd-conv.big > div'))],
        [96, true, 0, false, true]);
      check('under it the rounds are one line each, 320 wide, the newest picked, no back line, no second convergence', [Math.round(box(q('#rpRounds .pa-drill-list')).width), getComputedStyle(rb(2).querySelector('.rd-in')).display, getComputedStyle(rb(2).querySelector('.rd-mini')).display, rb(2).classList.contains('pa-picked'), getComputedStyle(crumb()).display, getComputedStyle(q('#rpRounds .pa-drill-list .rd-conv')).display,
        box(q('#rpRounds .pa-drill')).left >= box(q('#rpRounds .pa-drill-list')).right - 1, box(q('#rpRounds .pa-drill-list')).top >= box(vb()).bottom - 1], [320, 'none', 'block', true, 'none', 'none', true, true]);
      check('the round\'s bar, counts and change show once: in its detail, under its chips', [qa('#rpRounds .rd-dcol > .rd-band .rd-bar.big').length, qa('#rpRounds .rd-bar.big').length, qa('#rpRounds .rd-dcol > .rd-band .rd-bm').length], [1, 1, 0]);
      check('the detail is a column titled with the round, its chips without Comments; the round\'s comments are the third column, 340 wide', [words(q('#rpRounds .rd-dt .rd-dn')), chips().map(c => c[0]), cols().length, Math.round(box(cols()[1]).width), words(cols()[1].querySelector('.tp-h')), cols()[1].querySelectorAll('.pa-cr').length],
        ['Round 2', ['Note', 'Changes2', 'Checks'], 2, 340, 'Comments2In Comments', 2]);
      rb(2).focus();
      key(rb(2), 'j');
      await until(() => rb(1).classList.contains('pa-picked'));
      check('J runs down the rounds; the detail follows; a round left on Comments shows its note, its comments beside', [document.activeElement === rb(1), chips().find(c => c[1] === 'true')[0], words(q('#rpRounds .rd-dt .rd-dn')), cols()[1].querySelectorAll('.pa-cr').length], [true, 'Note', 'Round 1', 1]);
      const row3 = () => q('#rpRounds .rd-ctx .pa-cr'), tx3 = row3().querySelector('.tp-cr');
      // the row goes to the editor through CB.pane.reveal, which restores a maximized pane: held here to look at the column
      const revealWas = window.revealEditor;
      let revealed = 0;
      window.revealEditor = () => { revealed++; };
      tx3.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      await until(() => !!q('#rpRounds .rd-ctx .pa-cr .tp-crx'));
      window.revealEditor = revealWas;
      check('a comment of the third column opens in place there, and goes to the editor out from under the maximized pane', [[...q('#rpRounds .rd-ctx .pa-cr .tp-crx').querySelectorAll('.tp-btn')].map(words), revealed, opened.length > 0], [['Reopen'], 1, true]);
      row3().querySelector('.tp-cr').focus();
      key(document.activeElement, 'Escape');
      check('Esc closes it first', [!!q('#rpRounds .rd-ctx .pa-cr .tp-crx'), root().dataset.paDrill], [false, 'split']);
      check('wide, nothing runs off the edge', spill(), []);
      rb(1).click();
      key(q('#rpRounds .pa-drill'), 'Escape');
      check('Esc in a detail column hands the focus to the list', [document.activeElement === rb(1), root().dataset.paDrill], [true, 'split']);
      CB.panes.maximize('right', false);
      dispatchEvent(new Event('resize'));
      await until(() => root().dataset.paDrill === 'push');
      check('narrowed, the round picked becomes the pushed view', [words(crumb().querySelector('.nm')), getComputedStyle(crumb()).display, root().dataset.tier === 'wide'], ['Round 1', 'flex', false]);
      key(q('#rpRounds .pa-drill'), 'Escape');
      await until(() => !root().dataset.paDrill);

      // short: docked bottom, rounds one line each | the picked round | its comments
      CB.dock.move('rounds', 'bottom');
      CB.panes.show('rounds');
      q('#sidebar').style.display = 'none';
      CB.panes.hide('right');
      dispatchEvent(new Event('resize'));
      await until(() => !!q('#bpanel #rpRounds .pa.rd') && root().dataset.paDrill === 'split' && root().dataset.tier === 'short');
      const slot = box(q('#bpanel'));
      check('short: the convergence is one line on the list column, a round one line with its small bar, no band', [getComputedStyle(q('#rpRounds .rd-vl')).display, Math.round(box(q('#rpRounds .rd-vl')).height), /→/.test(q('#rpRounds .rd-vl').textContent), getComputedStyle(q('#rpRounds .pa-drill-list .rd-conv')).display, getComputedStyle(vb()).display,
        qa('#rpRounds .rd-rb').map(r => getComputedStyle(r.querySelector('.rd-in')).display), getComputedStyle(rb(2).querySelector('.rd-mini')).display, Math.round(box(q('#rpRounds .pa-drill-list')).width)],
        ['flex', 30, false, 'none', 'none', ['none', 'none'], 'block', 320]);
      check('w133c: the one-line convergence and a round\'s small bar show their tooltips in the app popover', [await tipEach('#rpRounds .rd-vl'), await tipEach('#rpRounds .rd-mini')], [[true, []], [true, []]]);
      const inCol = () => { const l = box(q('#rpRounds .pa-drill-list')); return [getComputedStyle(q('#rpRounds .rd-vl')).overflowX, [q('#rpRounds .rd-vl'), ...q('#rpRounds .rd-vl').children].every(x => box(x).right <= l.right + 1)]; };
      check('the line is clipped to the list column: nothing of it paints over the detail\'s head', inCol(), ['hidden', true]);
      check('beside it the picked round and its comments, in the slot, no back line', [cols().length, getComputedStyle(crumb()).display, box(q('#rpRounds .pa-drill')).bottom <= slot.bottom + 1, words(q('#rpRounds .rd-dt .rd-dn'))], [2, 'none', true, 'Round 2']);
      check('short, nothing runs off the edge', spill(), []);
      // the bottom slot beside a tree and a right pane, on a laptop: 480 wide
      const bhost = q('#bpanel'), bwas = bhost.style.cssText;
      bhost.style.cssText += ';width:480px;max-width:480px;flex:none';
      dispatchEvent(new Event('resize'));
      await until(() => Math.round(box(root()).width) <= 480 && root().dataset.tier === 'short');
      const lw = Math.round(box(q('#rpRounds .pa-drill-list')).width);
      check('at 480 wide the docked pane is still short: one-line rounds | the picked round, both showing, the line still in its column', [root().dataset.paDrill, lw >= 190 && lw <= 200, Math.round(box(q('#rpRounds .pa-drill')).width) >= 280, qa('#rpRounds .rd-rb').map(r => getComputedStyle(r.querySelector('.rd-in')).display), qa('#rpRounds .rd-rb').every(r => box(r).height > 0 && box(r).height <= 34), ...inCol()],
        ['split', true, true, ['none', 'none'], true, 'hidden', true]);
      bhost.style.cssText = bwas;
      dispatchEvent(new Event('resize'));
      await until(() => Math.round(box(root()).width) > 480);
      q('#sidebar').style.display = '';
      CB.dock.move('rounds', 'right');
      CB.panes.show('rounds');
      dispatchEvent(new Event('resize'));
      await until(() => !!q('#rpanel #rpRounds .pa.rd') && !root().dataset.paDrill);
      check('back in the right slot, the split\'s own pick is not pushed', !!root().dataset.paDrill, false);

      // Send clicked: the state every surface reads is "sending" until the server's answer is read
      const sendingWords = () => [words(q('#rpRounds .rd-drafting .m')), q('#rpRounds .rd-drafting').dataset.st || ''];
      const slow = window.fetch; let release;
      window.fetch = (u, o) => (String(u).includes('/api/reviews/submit') ? new Promise(r => { release = () => r(new Response(JSON.stringify({ ok: true, round: 3, delivered: 'typed', session: 'ACME-12-claude' }), { status: 200, headers: { 'Content-Type': 'application/json' } })); }) : slow(u, o));
      const sent = CB.reviews.submit(SPACE, { verdict: 'changes' });
      await until(() => !!release && sendingWords()[1] === 'sending');
      const stepNow = CB.inventory.stepFor({ ...itemOf(SPACE), agentWorking: false, state: 'idle', crew: {} }, []); // as with a session alive and idle
      check('the moment Send is clicked the round being drafted reads sending, in Rounds and in the step the chip words', [sendingWords(), CB.reviews.sending(SPACE), [stepNow.word, stepNow.next]],
        [['Sending round 3 to the agent…', 'sending'], { round: 3 }, ['Working', 'Sending round 3']]);
      REVIEW.rounds.push({ n: 3, verdict: 'changes', submitted: new Date().toISOString(), delivered: 'typed', deliveredAt: new Date().toISOString(), comments: ['c4'], feedback: '' });
      REVIEW.round = 4;
      REVIEW.comments.find(c => c.id === 'c4').status = 'submitted';
      REVIEW.comments.find(c => c.id === 'c4').round = 3;
      release();
      await sent;
      window.fetch = slow;
      await until(() => !!rb(3) && !CB.reviews.sending(SPACE));
      // w127e: the drafting line keeps its place, off, for the next round, which has no drafts yet
      check('the server\'s answer replaces it at once: round 3 is with the agent (its glyph and bar say so), nothing reads sending; round 4 has no drafts', [rb(3).dataset.st, words(rb(3).querySelector('.rd-live span:nth-child(2)')), qa('#rpRounds .rd-drafting').map(b => [words(b.querySelector('.m')), b.disabled]), CB.reviews.sending(SPACE)],
        ['run', '', [['Drafting round 4 · no drafts', true]], null]);

      // a round the agent took itself while it was queued (its outcome recorded) is answered, never queued
      const kept = JSON.parse(JSON.stringify({ rounds: REVIEW.rounds, comments: REVIEW.comments, round: REVIEW.round }));
      Object.assign(REVIEW.rounds[2], { author: 'reviewer', delivered: 'taken', outcome: { text: 'Named it.', commits: '1a2b3c4..5d6e7f8', at: new Date().toISOString() } });
      await CB.reviews.load(SPACE);
      await until(() => rb(3).dataset.st !== 'run');
      check('a round with its outcome recorded reads answered: no Queued line, no working line', [roundsutil.roundStats(CB.reviews.state(SPACE))[0].phase.id, !!rb(3).querySelector('.rd-queued'), !!rb(3).querySelector('.rd-live')], ['answered', false, false]);

      // many rounds: the chart fits the pane and shows the newest
      REVIEW.rounds = Array.from({ length: 41 }, (_, i) => ({ n: i + 1, verdict: 'changes', submitted: new Date(Date.now() - (50 - i) * 3600e3).toISOString(), delivered: 'typed', deliveredAt: new Date(Date.now() - (50 - i) * 3600e3).toISOString(), comments: Array.from({ length: 41 - i }, (_, k) => `m${i}-${k}`), feedback: '', outcome: { text: 'ok', at: new Date(Date.now() - (50 - i) * 3600e3 + 16 * 60e3).toISOString() } }));
      REVIEW.round = 42;
      await CB.reviews.load(SPACE);
      await width(380);
      await until(() => qa('#rpRounds .rd-rb').length === 41);
      const conv = () => q('#rpRounds .rd-conv'), convCols = () => qa('#rpRounds .rd-conv > span:not(.pa-conv-more)');
      check('41 rounds at 380px: the chart draws the columns that fit, the newest last, a gap for the ones between, the sequence in its tooltip, inside the pane', [convCols().length < 41, words(convCols()[convCols().length - 1].querySelector('u')), qa('#rpRounds .rd-conv .rd-gap').length, words(q('#rpRounds .rd-conv > div b')),
        qa('#rpRounds .rd-conv > *').every(el => box(el).right <= box(conv()).right + 1 && box(el).left >= box(conv()).left - 1), box(conv()).right <= box(root()).right + 1, conv().scrollWidth <= conv().clientWidth + 1, spill()],
        [true, 'R41', 1, 'Converging', true, true, true, []]);
      check('each round says how long it took, and the chart\'s tooltip the sequence', [words(rb(41).querySelector('.rd-rh .pa-q')), q('#rpRounds .rd-conv').title], ['took 16m', '41 → … → 5 → 4 → 3 → 2 → 1 comments']);
      Object.assign(REVIEW, kept);
      await CB.reviews.load(SPACE);
      await width(404);
      await until(() => qa('#rpRounds .rd-rb').length === 3);
      CB.inventory.get = itemOf;

      CB.rp.hide();
      CB.emit('reviews', { workspace: SPACE });
      check('the Changes pane has no round strip: no round text, no Send Now', [qa('#viewChanges .cv-rv, #viewChanges .cv-rv-text, #viewChanges [data-act="sendnow"]').length, typeof CB.reviewMode.sendNow], [0, 'function']);
      // the Changes pane's diff of rounds, picked in its head's menu
      const pick = () => words(q('#viewChanges .tp-head .pa-keyt')), note = () => words(q('#viewChanges .cvp-notes .cvp-back .tp-btn'));
      const fileRows = () => qa('#cvList .cvp-file .cvp-n').map(words);
      q('#viewChanges [data-pa="cv-head"]').click();
      const offered = qa('#menu > div:not(.msep)').map(words);
      hideMenu();
      check('the head\'s menu offers the rounds with snapshots, the working changes ticked', [offered.some(t => t.includes('Compare with another branch')), offered.some(t => t.includes('Round 2')), offered.find(t => t.includes('Working changes')).startsWith('✓'), note()], [true, true, true, '']);
      CB.roundView.set(SPACE, { from: 0, to: 2 });
      await until(() => fileRows().length === 2);
      check('the Changes view reads a diff of rounds through the shared read', shared.includes('base-2'), true);
      {
        // two callers asking one diff while it is out read it once; asked once it landed, it is read again
        const n = CALLS.length, asks = [sharedRead(SPACE, 1, 2), sharedRead(SPACE, 1, 2)];
        const [a, b] = await Promise.all(asks);
        const reads = () => CALLS.slice(n).filter(c => c.startsWith('GET /api/reviews/rounds/changes?') && c.includes('from=1&to=2')).length;
        const once = reads(), again = await sharedRead(SPACE, 1, 2);
        check('a diff of rounds asked twice at once is read once, its answer shared; asked after it landed, read again', [once, a === b, a.ok, again !== a, reads()], [1, true, true, true, 2]);
      }
      check('the pick is kept for a reload', JSON.parse(localStorage.getItem('cb.roundView.' + SPACE)), { from: 0, to: 2 });
      const store = () => q('#cvList .cvp-file[data-path$="/store.go"]');
      check('a file with the rounds\' comments has their count', words(store().querySelector('.tp-cr .pa-cmt')), '1');
      check('its tooltip says they came with these rounds; the pane lists no comment text', [store().querySelector('.tp-cr').title.includes('1 comment sent with these rounds'), qa('#cvPane .cvp-cm, #cvPane .tp-crx, #cvPane .pa-row[data-open]').length], [true, 0]);
      store().querySelector('.tp-cr').click();
      const head = cls => words(q(`.cb-review .cb-rv-head-${cls}`));
      await until(() => head('cur').startsWith('Round 2') && !!q('.cb-review .cb-rv-thread .cb-cm'), 30000);
      check('a file opens in the review tab as the base and round 2 hold it, read-only', [head('base'), head('cur'), words(q('.cb-review .cb-rv-count'))],
        ['Base', 'Round 2 (read-only)', '']);
      const sideText = scheme => { const m = monaco.editor.getModels().find(x => x.uri.scheme === scheme && x.uri.path.endsWith('/store.go') && !x.isDisposed()); return m ? m.getValue() : null; };
      check('the sides are the two versions', [sideText('cb-base'), sideText('cb-round')], [FILES.base, FILES[2]]);
      check('round 2\'s comment shows on its side, under the line its anchor is on', qa('.cb-review .cb-rv-thread .cb-cm').map(c => c.dataset.id), ['c2']);
      check('the review tab says it is read-only', q('.cb-review [data-a="mode"]').title, 'Reviewing (A review round\'s snapshot is read-only: pick Working changes in the Changes view to edit)');
      const selected = () => words(q('#cvList .pa-row.sel .cvp-n'));
      q('.cb-review [data-a="prevFile"]').click();
      await until(() => selected() === 'backoff.go');
      check('the tab\'s file arrows move the list\'s selection with them', selected(), 'backoff.go');
      q('.cb-review [data-a="nextFile"]').click();
      await until(() => selected() === 'store.go');
      check('and back', selected(), 'store.go');
      q('#viewChanges [data-pa="cv-rdclear"]').click();
      await until(() => !CB.roundView.get(SPACE) && head('cur').startsWith('Current version'), 30000);
      check('Working changes goes back, the tab showing the working file', [CB.roundView.get(SPACE), note(), head('cur')], [null, '', 'Current version']);
      CB.rounds.open(2);
      await until(() => !!q('#rpRounds .pa-drill'));
      q('#rpRounds .pa-drill-bar [data-pa-dv="changes"]').click();
      await until(() => !!q('#rpRounds .rd-fr[data-rd="file"]'));
      q('#rpRounds .rd-fr[data-rd="file"]').click();
      check('a file of the Rounds tab shows the changes after its round in the Changes view', CB.roundView.get(SPACE), { from: 2, to: 0 });
      await until(() => head('base').startsWith('Round 2'), 30000);
      check('and opens in the review tab: round 2 against now', [head('base'), head('cur')], ['Round 2', 'Now']);
      // a3-49: a diff of rounds that changed no file leaves no preview tab saying its sides are identical
      const reviewTabs = () => CB.groups.list().flatMap(g => g.tabs).filter(t => t.kind === 'review').length;
      const tabsBefore = reviewTabs();
      const liveRounds = CB.reviews.state(SPACE).rounds, third = { n: 3, verdict: 'changes', submitted: new Date().toISOString(), summary: '', comments: [], feedback: '', delivered: 'typed', snapshots: { api: 'b'.repeat(40) } };
      liveRounds.push(third);
      ROUNDS.none = '2-3';
      CB.roundView.set(SPACE, { from: 2, to: 3 });
      await until(() => reviewTabs() === 0 && !!q('#viewChanges .pa-empty'), 15000);
      check('a diff of rounds with no changed file closes the preview tab left open and says so once in the list', [tabsBefore > 0, reviewTabs(), /changed no files/.test((q('#viewChanges .pa-empty') || {}).textContent || '')],
        [true, 0, true]);
      ROUNDS.none = '';
      if (liveRounds.includes(third)) liveRounds.splice(liveRounds.indexOf(third), 1);
      CB.roundView.set(SPACE, null);

      // a3-23: Review hand-off after an answered round lands on that round, not on the whole hand-off
      // (the stub keeps a file as round 2 held it: round 2 is the newest here)
      const later = REVIEW.rounds.splice(2), last = REVIEW.rounds[REVIEW.rounds.length - 1], lastWas = JSON.stringify(last);
      Object.assign(last, { delivered: 'typed', deliveredAt: new Date().toISOString(), outcome: { text: 'Named it.', at: new Date().toISOString() }, snapshots: last.snapshots || REVIEW.rounds[1].snapshots });
      await CB.reviews.load(SPACE);
      CB.rp.hide();
      const landed = await CB.rounds.reviewAnswer(SPACE);
      await until(() => head('base').startsWith(`Round ${last.n}`), 30000);
      check('Review hand-off after an answered round opens that round\'s detail in Rounds and its first changed file in Now vs the round',
        [landed, CB.rp.visible() && CB.rp.active(), CB.rounds.drill().current(), CB.roundView.get(SPACE), head('base'), head('cur')], [true, 'rounds', String(last.n), { from: last.n, to: 0 }, `Round ${last.n}`, 'Now']);
      const counted = CB.rounds.answerFiles(SPACE);
      check('and the chip counts the files changed since that round, not the whole change', [counted && counted.n, counted && counted.files > 0, chiputil.chipOf({ path: SPACE, key: 'ACME-12', kind: 'ticket', asks: [], changed: 99, sinceRound: counted,
        step: { word: 'Review', actor: 'you', tone: 'you', next: '' }, ticket: { review: { round: last.n + 1, submitted: last.submitted } } }, {}).detail], [last.n, true, `${counted && counted.files} file${counted && counted.files === 1 ? '' : 's'}`]);
      for (const k of Object.keys(last)) delete last[k];
      Object.assign(last, JSON.parse(lastWas));
      REVIEW.rounds.push(...later);
      CB.roundView.set(SPACE, null);

      // r20fable-1: the open round is the workspace's own. Another workspace with the same round
      // numbers opens on its list; going back opens the round left open; a round gone is not opened.
      {
        await CB.reviews.load(SPACE);
        const OTHER = '/home/me/ws/other-1', wsWas = CB.reviews.workspace, stWas = CB.reviews.state, base = stWas(SPACE);
        const otherSt = { ...base, rounds: base.rounds.slice() }, had = CB.rounds.drill().current();
        const go = async to => { CB.reviews.workspace = () => to; CB.emit('workspace', {}); await sleep(300); CB.rounds.refresh(); await sleep(200); };
        CB.reviews.state = (ws = CB.reviews.workspace()) => (ws === OTHER ? otherSt : stWas(ws));
        CB.rounds.drill().open('2', { focus: false });
        await until(() => CB.rounds.drill().current() === '2');
        await go(OTHER);
        check('another workspace with a round 2 opens on its list, not on round 2', [CB.rounds.drill().current(), document.querySelectorAll('.pa.rd .rd-list .rd-rb').length > 1], ['', true]);
        CB.rounds.drill().open('2', { focus: false });
        await until(() => CB.rounds.drill().current() === '2');
        await go(SPACE);
        check('back, the round it had open is open again', CB.rounds.drill().current(), '2');
        otherSt.rounds = base.rounds.slice(0, 1);
        await go(OTHER);
        check('a workspace whose round left open is gone opens on its list', CB.rounds.drill().current(), '');
        CB.reviews.workspace = wsWas;
        CB.reviews.state = stWas;
        await go(SPACE);
        if (had) CB.rounds.drill().open(had, { focus: false }); else CB.rounds.drill().close({ focus: false });
      }
      await CB.reviews.load(SPACE);

      const alt6 = () => document.dispatchEvent(new KeyboardEvent('keydown', { code: 'Digit6', key: '6', altKey: true, bubbles: true, cancelable: true }));
      CB.rp.hide();
      alt6();
      await sleep(50);
      check('Alt+6 shows the tab', [CB.rp.visible(), CB.rp.active()], [true, 'rounds']);
      alt6();
      await sleep(50);
      check('Alt+6 again hides it', CB.rp.visible() && CB.rp.active() === 'rounds', false);
      // ---- live findings: many rounds, and a check that never reported on a round that ended
      {
        const hourMs = 3600e3, t0 = Date.now(), at = h => new Date(t0 - h * hourMs).toISOString();
        REVIEW.comments = REVIEW.comments.filter(c => c.id !== 'c4');
        REVIEW.rounds = Array.from({ length: 12 }, (_, i) => ({ n: i + 1, verdict: 'changes', submitted: at(30 - i), summary: '', comments: i === 0 ? ['c1'] : i === 1 ? ['c2', 'c3'] : [], feedback: '', delivered: 'typed', deliveredAt: at(30 - i),
          outcome: { text: 'Done.', at: at(29.5 - i), results: i === 11 ? [{ name: 'go test ./...', kind: 'test', state: 'run' }, { name: 'vitest', kind: 'test', state: 'pass' }] : [] } }));
        await CB.reviews.load(ROUNDS.SPACE);
        CB.panes.show('rounds');
        await sleep(600);
        const conv = document.querySelector('#rpanel .rd .pa-conv');
        const label = conv ? conv.getAttribute('aria-label') : '';
        check('twelve rounds: the counts are the picture\'s label cut to the first and the newest five, and no arrow is text in the pane', [/^\d+ → … → \d+ → \d+ → \d+ → \d+ → \d+ /.test(label), document.querySelector('#rpanel .rd').textContent.includes('→ …')], [true, false]);
        const stats = roundsutil.roundStats(REVIEW), last = stats.find(x => x.n === 12);
        check('a check still running on a round that ended reads not finished, grey', last.results.map(x => [x.state, x.st]), [['unfinished', 'none'], ['pass', 'ok']]);
      }
      {
        // 41 rounds in a side pane: the columns that fit, the newest always among them (N-P2, N-P3, N-P8)
        await manyRounds(41);
        const rd = () => document.querySelector('#rpanel .pa.rd'), conv = () => rd().querySelector('.rd-conv:not(.big)');
        const fits = () => { const c = conv(), pr = rd().getBoundingClientRect(), labels = [...c.querySelectorAll(':scope > span u')].map(u => u.getBoundingClientRect()); return [c.scrollWidth <= c.clientWidth + 1, c.querySelector(':scope > div').getBoundingClientRect().right <= pr.right, labels.every((r, i) => !i || r.left >= labels[i - 1].right), words(c.querySelector(':scope > span:last-of-type u')), words(c.querySelector(':scope > span u')), c.querySelectorAll('.rd-gap').length, /^Approved|^Converging|^Steady|^Growing/.test(words(c.querySelector(':scope > div')))]; };
        for (const w of [482, 380]) {
          await width(w);
          await until(() => { dispatchEvent(new Event('resize')); return conv().scrollWidth <= conv().clientWidth + 1; }, 3000);
          check(`41 rounds at ${w}px: the convergence fits, no label touches the next, the first round, one gap, the newest round and the trend's word all show`, fits(), [true, true, true, 'R41', 'R1', 1, true]);
        }
        check('the gap says which rounds it stands for, and counts as none', [/^R2 to R\d+: not drawn/.test(conv().querySelector('.rd-gap').title), words(conv().querySelector('.rd-gap'))], [true, '…']);
        const names = [...rd().querySelectorAll('.rd-list > .rd-rb > .rd-rh > b')];
        check('every round keeps its whole name, with or without a bar', [names.length, names.filter(b => b.scrollWidth > b.clientWidth + 1).length, words(names[0])], [41, 0, 'Round 41']);
        const s36 = roundsutil.roundStats(REVIEW).find(x => x.n === 36), meta = rd().querySelector('.rd-rb[data-id="36"] .rd-rh .m');
        check('a round is dated by its send, the moment Comments says (N-P8)', [s36.when === Date.parse(REVIEW.rounds[35].deliveredAt), s36.when !== s36.at, words(meta).startsWith(paneutil.when(s36.when))], [true, true, true]);
        CB.panes.maximize('right', true);
        await until(() => { dispatchEvent(new Event('resize')); return rd().dataset.tier === 'wide'; }, 5000);
        await sleep(300);
        const picked = rd().querySelector('.rd-rb.pa-picked');
        check('beside its detail the picked round\'s bar is drawn once, in the detail (A2-20)', [!!picked, picked ? getComputedStyle(picked.querySelector('.rd-mini')).visibility : '', !!rd().querySelector('.pa-drill .rd-bar.big')], [true, 'hidden', true]);
        CB.panes.maximize('right', false);
      }
      {
        // r31: a review of 40 rounds reads the changes of the rounds on screen and the one beside each,
        // in the background, in one read (perf2: CB.reviews.roundBatch); the rest as they scroll into
        // view. A block draws from the round list alone, its change read or not.
        const was = CB.reviews.roundChanges, wasBatch = CB.reviews.roundBatch, asked = [], out = { now: 0, max: 0 }, prio = [], reads = [];
        // headless Chrome under a virtual time budget draws one frame, at load, so an
        // IntersectionObserver hears of no scroll: intersected() tells each what its targets cross of
        // its root now, as the browser's frame would (board.html's)
        const realIO = window.IntersectionObserver, seen = [];
        window.IntersectionObserver = class {
          constructor(cb, o = {}) { this.cb = cb; this.root = o.root || null; this.els = new Set(); seen.push(this); }
          observe(el) { this.els.add(el); }
          unobserve(el) { this.els.delete(el); }
          disconnect() { this.els.clear(); }
        };
        const intersected = () => {
          for (const o of seen) {
            const rb = o.root ? o.root.getBoundingClientRect() : new DOMRect(0, 0, innerWidth, innerHeight);
            const entries = [...o.els].filter(t => t.isConnected).map(target => { const r = target.getBoundingClientRect(); return { target, isIntersecting: r.bottom > rb.top && r.top < rb.bottom }; });
            if (entries.length) o.cb(entries, o);
          }
        };
        CB.reviews.roundChanges = (ws, from, to, o) => {
          asked.push(from); reads.push([from]); if (!(o && o.background)) prio.push(from); out.now++; out.max = Math.max(out.max, out.now);
          return sleep(80).then(() => sharedRead(ws, from, to, o)).finally(() => { out.now--; });
        };
        CB.reviews.roundBatch = (ws, ns, o) => {
          asked.push(...ns); reads.push(ns); if (!(o && o.background)) prio.push(...ns); out.now++; out.max = Math.max(out.max, out.now);
          return sleep(80).then(() => wasBatch(ws, ns, o)).finally(() => { out.now--; });
        };
        try {
          const hourMs = 3600e3, t0 = Date.now(), at = h => new Date(t0 - h * hourMs).toISOString();
          REVIEW.rounds = Array.from({ length: 40 }, (_, i) => ({ n: i + 1, verdict: 'changes', submitted: at(60 - i), summary: '', comments: i === 0 ? ['c1'] : i === 1 ? ['c2', 'c3'] : [], feedback: '', delivered: 'typed', deliveredAt: at(59.9 - i),
            outcome: { text: 'Done.', at: at(59.5 - i), results: [] }, snapshots: { api: 'a'.repeat(40) } }));
          if (CB.rounds.drill() && CB.rounds.drill().current()) CB.rounds.drill().close({ focus: false });
          await CB.reviews.load(SPACE);
          CB.panes.show('rounds');
          const list = () => q('#rpRounds .rd-list'), rows = () => qa('#rpRounds .rd-list > .rd-rb');
          await until(() => rows().length === 40);
          // the blocks crossing the list are told, then the reads they asked for land (none out, three polls running)
          const settled = async () => { intersected(); for (let quiet = 0, i = 0; quiet < 3 && i < 100; i++) { await sleep(40); quiet = out.now ? 0 : quiet + 1; } };
          await settled();
          const box = list().getBoundingClientRect(), ids = rows().map(r => r.dataset.id);
          const onScreen = rows().map((r, i) => [i, r.getBoundingClientRect()]).filter(([, b]) => b.bottom > box.top && b.top < box.bottom).map(([i]) => i);
          const near = new Set(onScreen.flatMap(i => [i - 1, i, i + 1]).filter(i => i >= 0 && i < 40).map(i => ids[i]));
          const first = [...new Set(asked.map(String))].sort((a, b) => a - b), want = [...near].sort((a, b) => a - b);
          check('40 rounds open reading only the rounds on screen and the one beside each, in the background, three at once and the newest\'s for its chip',
            [first, out.max <= 4, onScreen.length < 38, prio.filter(n => n !== 40)], [want, true, true, []]);
          check('perf2: they open in one read of them all, besides the newest\'s for its chip', [reads.filter(ns => !(ns.length === 1 && ns[0] === 40)).length, reads.flat().length], [1, new Set(reads.flat()).size]);
          const r1 = q('#rpRounds .rd-rb[data-id="1"]');
          check('a round not read yet draws from the round list: its name and when, and no change bar in the list',
            [asked.includes(1), words(r1.querySelector('.rd-rh b')), words(r1.querySelector('.rd-rh .m')).length > 0, qa('#rpRounds .rd-list .rd-dbar').length], [false, 'Round 1', true, 0]);
          // a round opened from off screen reads its change for its detail, and the rounds beside it (its "Since" line)
          CB.rounds.show(5);
          await settled();
          await until(() => /Changes\s*2/.test(words(q('#rpRounds .pa-drill .pa-drill-bar'))), 3000);
          check('a round opened from off screen reads its change and the rounds beside it; its Changes chip counts the files', [[4, 5, 6].map(n => asked.includes(n)), asked.includes(8), /Changes\s*2/.test(words(q('#rpRounds .pa-drill .pa-drill-bar')))], [[true, true, true], false, true]);
          CB.rounds.drill().close({ focus: false });
          await settled();
          const sc = list();
          // scrolled through without stopping: a round that showed is read after those on screen, not dropped
          for (let i = 0; i < 80 && sc.scrollTop + sc.clientHeight < sc.scrollHeight - 1; i++) { sc.scrollTop += Math.max(40, sc.clientHeight / 2); intersected(); await sleep(10); }
          await settled();
          check('scrolled through to the bottom, every round\'s change is read, once, no more out at once', [new Set(asked).size, asked.length, out.max <= 4], [40, 40, true]);
          // the request scheduler (netsched.js) hears it through fetch's sched option
          const realFetch = window.fetch, sched = [];
          window.fetch = (u, init) => { if (String(u).includes('/api/reviews/rounds/changes')) sched.push((init && init.sched) || ''); return realFetch(u, init); };
          try { await sharedRead(SPACE, 7, 8, { background: true }); await sharedRead(SPACE, 7, 9); } finally { window.fetch = realFetch; }
          check('a diff of rounds read in the background asks the request scheduler for background work; one asked as clicked asks nothing', sched, ['background', '']);
        } finally { CB.reviews.roundChanges = was; CB.reviews.roundBatch = wasBatch; window.IntersectionObserver = realIO; }
      }
      {
        // r31: switched within 100ms of opening workspace A (40 rounds), A's reads are parked (the
        // request scheduler, netsched.js, holds them until A shows again; the spy here does the same).
        // B, the one shown, reads its rounds on screen at once, its own three out, and back on A
        // A's reads finish. The switch goes the pane's way (here() moves, a cb:reviews for it).
        const B = SPACE + '-b', realIO = window.IntersectionObserver, realWs = CB.reviews.workspace, realFetch = window.fetch, was = CB.reviews.roundChanges, wasBatch = CB.reviews.roundBatch;
        const seen = [];
        window.IntersectionObserver = class {
          constructor(cb, o = {}) { this.cb = cb; this.root = o.root || null; this.els = new Set(); seen.push(this); }
          observe(el) { this.els.add(el); }
          unobserve(el) { this.els.delete(el); }
          disconnect() { this.els.clear(); }
        };
        const intersected = () => {
          for (const o of seen) {
            const rb = o.root ? o.root.getBoundingClientRect() : new DOMRect(0, 0, innerWidth, innerHeight);
            const entries = [...o.els].filter(t => t.isConnected).map(target => { const r = target.getBoundingClientRect(); return { target, isIntersecting: r.bottom > rb.top && r.top < rb.bottom }; });
            if (entries.length) o.cb(entries, o);
          }
        };
        let cur = SPACE;
        const log = [], done = new Set();
        CB.reviews.workspace = () => cur;
        CB.reviews.roundChanges = (ws, from, to, o) => {
          log.push({ ws, from, t: performance.now() });
          return (async () => { await sleep(80); while (cur !== ws) await sleep(20); const r = await was(ws, from, to, o); done.add(`${ws}#${from}`); return r; })();
        };
        CB.reviews.roundBatch = (ws, ns, o) => {
          const t = performance.now();
          for (const from of ns) log.push({ ws, from, t });
          return (async () => { await sleep(80); while (cur !== ws) await sleep(20); const r = await wasBatch(ws, ns, o); for (const from of ns) done.add(`${ws}#${from}`); return r; })();
        };
        window.fetch = (u, init) => {
          const url = new URL(String(u), 'http://workbench.test');
          if (url.pathname === '/api/reviews' && url.searchParams.get('workspace') === B) return Promise.resolve(new Response(JSON.stringify({ ...REVIEW, workspace: B }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
          return realFetch(u, init);
        };
        try {
          const hourMs = 3600e3, t0 = Date.now(), at = h => new Date(t0 - h * hourMs).toISOString();
          REVIEW.rounds = Array.from({ length: 40 }, (_, i) => ({ n: i + 1, verdict: 'changes', submitted: at(70 - i), summary: '', comments: i === 0 ? ['c1'] : i === 1 ? ['c2', 'c3'] : [], feedback: '', delivered: 'typed', deliveredAt: at(69.9 - i),
            outcome: { text: 'Done.', at: at(69.5 - i), results: [] }, snapshots: { api: 'b'.repeat(40) } }));
          if (CB.rounds.drill() && CB.rounds.drill().current()) CB.rounds.drill().close({ focus: false });
          await CB.reviews.load(B);
          await CB.reviews.load(SPACE);
          CB.panes.show('rounds');
          const rows = () => qa('#rpRounds .rd-list > .rd-rb');
          await until(() => rows().length === 40);
          const list = q('#rpRounds .rd-list');
          list.scrollTop = 0;
          const box = list.getBoundingClientRect(), ids = rows().map(r => r.dataset.id);
          const onScreen = rows().map((r, i) => [i, r.getBoundingClientRect()]).filter(([, b]) => b.bottom > box.top && b.top < box.bottom).map(([i]) => i);
          const near = [...new Set(onScreen.flatMap(i => [i - 1, i, i + 1]).filter(i => i >= 0 && i < 40).map(i => +ids[i]))];
          intersected();
          await sleep(30);
          const aOut = log.filter(x => x.ws === SPACE).length;
          const t = performance.now();
          cur = B;
          CB.emit('reviews', { workspace: B });
          await sleep(0);
          intersected();
          await until(() => log.filter(x => x.ws === B).length >= 3, 1000);
          const bLog = log.filter(x => x.ws === B);
          check('switched within 100ms of opening A, B reads its rounds on screen at once, three of its own out while A\'s are parked',
            [aOut > 0, bLog.length >= 3, bLog.length ? Math.round(bLog[0].t - t) < 50 : false, [...done].filter(k => k.startsWith(SPACE + '#')).length], [true, true, true, 0]);
          await until(() => near.every(n => done.has(`${B}#${n}`)), 5000);
          check('B reads every round it shows, and the ones beside them', near.filter(n => !done.has(`${B}#${n}`)), []);
          cur = SPACE;
          CB.emit('reviews', { workspace: SPACE });
          await sleep(0);
          intersected();
          await until(() => near.every(n => done.has(`${SPACE}#${n}`)), 5000);
          check('back on A, its parked reads finish and the rest of its rounds on screen are read', near.filter(n => !done.has(`${SPACE}#${n}`)), []);
        } finally {
          cur = SPACE; CB.reviews.workspace = realWs; CB.reviews.roundChanges = was; CB.reviews.roundBatch = wasBatch; window.fetch = realFetch; window.IntersectionObserver = realIO;
          CB.emit('reviews', { workspace: SPACE });
        }
      }
      {
        // perf2: a read of the comments again names the answer held; on the server's 304 they stay as
        // they are, telling no cb:reviews; once they change, the new answer is told
        await CB.reviews.load(SPACE);
        const held = CB.reviews.state(SPACE), heard = [], off = CB.on('reviews', d => heard.push(d.workspace));
        const answers = REVIEW_ANSWERS.length;
        await CB.reviews.load(SPACE);
        const same = [REVIEW_ANSWERS.slice(answers), CB.reviews.state(SPACE) === held, heard.length];
        REVIEW.comments.push({ ...REVIEW.comments[0], id: 'c9', body: 'One more.', status: 'draft', round: 0 });
        await CB.reviews.load(SPACE);
        off();
        REVIEW.comments.pop();
        check('perf2: the comments read again name the answer held: a 304 keeps them and tells nothing; a change is read and told',
          [same, REVIEW_ANSWERS.at(-1), CB.reviews.state(SPACE).comments.some(c => c.id === 'c9'), heard.includes(SPACE)], [[[304], true, 0], 200, true, true]);
        await CB.reviews.load(SPACE);
      }
      check('w133c: every titled element shown at the end shows its tooltip in the app popover', await tipSweep(document), []);
      check('the page threw no error', ERRORS, []);
    } catch (err) { OUT.error = String((err && err.stack) || err); } finally {
      OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
      document.getElementById('out').textContent = JSON.stringify(OUT, null, 1);
    }
  });
})();
