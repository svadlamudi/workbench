'use strict';
// hiddendprscases.js: w127d, the hidden-buttons sweep, for the PRs tab (prs.js), run in hiddend-prs.html
// on harness.html's world (the ticket PROJ-1024's five PRs, GitHub on, the ticket tool on). Each case
// is a row of the survey (qa/o-chrome/w127-hidden-survey.md, section 4): the tab, button, select or menu
// row stands in the state that used to hide it, off, with why as its tooltip, its second line or its
// status as its label, and a click on it does nothing and sends nothing. It writes {cases: [{label, ok,
// got, want}], error} into #out.
(async () => {
  const OUT = { cases: [] };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 8000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(20); } return true; }
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const words = el => (el ? el.textContent.replace(/\s+/g, ' ').trim() : null);
  const off = el => (el ? [words(el), !!el.disabled, el.getAttribute('title') || ''] : ['not drawn']);
  const pane = document.getElementById('rpPRs'), q = s => pane.querySelector(s), qa = s => [...pane.querySelectorAll(s)];
  const rowBtn = el => el.querySelector(':scope > [data-pa="row"]');
  const entry = url => q(`.pp-pr[data-url="${CSS.escape(url)}"]`);
  const fbRow = id => q(`.pp-fb-row[data-id="${id}"]`);
  // sends counts what the tab asked that is no read: a ready, a POST of any kind
  const realFetch = window.fetch;
  let SENT = 0;
  window.fetch = (url, opts = {}) => { if (String(opts.method || 'GET').toUpperCase() !== 'GET') SENT++; return realFetch(url, opts); };
  const quiet = async el => { if (!el) return 'not drawn'; const n = SENT, toasts = TOASTS.length; el.click(); await sleep(200); return SENT === n && TOASTS.length === toasts && !document.querySelector('.modal:not(.hidden)'); };
  // MENU is what the last ⋯ or right click offered: [label, off, its second line]
  window.MENU = [];
  CB.menu = { open: (x, y, items) => { MENU = items; }, openAt: (at, items) => { MENU = items; } };
  const rows = items => items.filter(i => i !== 'sep').map(i => [i.html.replace(/<[^>]+>/g, '').replace('✓', ''), !!i.disabled, i.desc || '']);
  const rowOf = (items, label) => rows(items).find(r => r[0] === label) || null;
  const ctx = el => { MENU = []; rowBtn(el).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })); return MENU; };
  function show() {
    ACTIVE = 'prs';
    for (const p of document.getElementById('host').children) p.classList.toggle('hidden', p.dataset.rpPane !== 'prs');
    CB.rpTabs.prs.show();
  }
  const drawn = n => until(() => (qa('.pp .pp-pr').length === n || !!q('.pp-drill')) && !CB.prs.busy() && qa('.pp-pr').every(r => r.dataset.state), 8000, `${n} PRs drawn`);
  const ALL = PRS.prs.slice(), LIB = ALL[0], INFRA = ALL[1];

  try {
    await until(() => window.READY !== false && CB.rpTabs && CB.rpTabs.prs);
    show();
    await drawn(ALL.length);

    // prs.js:279 the Checks tab stands with GitHub on, off with none failing
    const tab = () => q('[data-pp-tab="checks"]');
    check('prs.js:426 every check passing: the Checks tab stands, off, saying so', off(tab()), ['Checks', true, 'No failing checks']);
    check('prs.js:426 a click on it keeps the PRs tab and sends nothing', [await quiet(tab()), q('.pp').dataset.tab], [true, 'prs']);

    // prs.js:470 an open row's Mark ready on a PR that is no draft: "Ready for review", off
    rowBtn(entry(LIB)).click();
    await until(() => !!(entry(LIB) || q('.pp-drill')) && !!pane.querySelector('[data-pp="ready"]'), 8000, 'the open row\'s Mark ready');
    const ready = () => pane.querySelector('[data-pp="ready"]');
    check('prs.js:536 an open PR that is no draft: Mark ready stands as "Ready for review", off, saying why', off(ready()), ['Ready for review', true, 'Already ready for review']);
    const asked = () => ASKED.filter(a => a.route === 'ready').length, was = asked();
    check('prs.js:536 a click on it asks nothing: no ready, no dialog', [await quiet(ready()), asked()], [true, was]);
    entry(LIB) && entry(LIB).querySelector('[data-pa="more"]') && entry(LIB).querySelector('[data-pa="more"]').click();
    check('prs.js:536 its ⋯: Mark ready for review drawn off, why its second line', rowOf(MENU, 'Mark ready for review'), ['Mark ready for review', true, 'Already ready for review']);
    CB.prs.back();
    PR_ROWS[INFRA] = { state: 'MERGED' };
    CB.prs.refresh();
    await until(() => !CB.prs.busy() && entry(INFRA) && entry(INFRA).dataset.state === 'merged', 8000, 'INFRA merged');
    rowBtn(entry(INFRA)).click();
    await until(() => !!ready(), 8000, 'the merged PR\'s Mark ready');
    check('prs.js:536 a merged PR: "Ready for review" off, saying it is merged', off(ready()), ['Ready for review', true, 'It is merged']);
    CB.prs.back();
    delete PR_ROWS[INFRA];

    // prs.js:758 the head's ⋯ with no draft: marking the drafts stands off
    check('prs.js:1400 (prsutil.js:1017) the head\'s ⋯ with no draft: Mark the drafts ready drawn off, why its second line',
      rowOf(CB.prs.menu(), 'Mark the drafts ready for review'), ['Mark the drafts ready for review', true, 'No drafts to mark ready']);

    // prs.js:556 a failing check without a run link: Open its run stands off
    PR_ROWS[LIB] = { checks: 'red', failing: [{ name: 'lint', url: '' }] };
    CB.prs.refresh();
    await until(() => !CB.prs.busy() && !!q('[data-pp-tab="checks"]:not(:disabled)'), 8000, 'the Checks tab on');
    CB.prs.tab('checks');
    await until(() => !!q('.pp-ck-row'), 8000, 'a check row');
    rowBtn(q('.pp-ck-row')).click();
    await until(() => !!q('.pp-ck-row[data-open] .tp-btns .tp-btn'), 8000, 'the check opened');
    const run = q('.pp-ck-row[data-open] .tp-btns .tp-btn');
    check('prs.js:548 a check GitHub gave no run link for: Open its run stands, off, saying so', [off(run), run.tagName], [['Open its run', true, 'GitHub gave no run link for this check'], 'BUTTON']);
    const opened = [], openWas = window.open;
    window.open = u => { opened.push(u); return null; };
    check('prs.js:548 a click on it opens nothing', [await quiet(run), opened], [true, []]);
    window.open = openWas;
    delete PR_ROWS[LIB];
    CB.prs.tab('prs');
    CB.prs.refresh();
    await until(() => !CB.prs.busy() && !!q('[data-pp-tab="checks"]:disabled'), 8000, 'the Checks tab off again');

    // prs.js:576/580 the Feedback tab: Read all reads "All read"; Send reads "Nothing to send"
    const at = '2026-10-20T14:00:00Z';
    const T2 = { id: 'T2', kind: 'thread', url: LIB + '#discussion_r2', author: 'erin', at, body: 'A failed write is dropped here.', resolved: true, outdated: false, side: 'new', path: 'b.go', rel: 'lib/b.go', line: 3 };
    const MINE = { id: 'M1', kind: 'comment', url: LIB + '#issuecomment-9', author: 'me', mine: true, at, body: 'Rebased.', resolved: false, outdated: false };
    window.FB_ITEMS = url => (url === LIB ? [T2, MINE] : []);
    await CB.prs.feedback();
    CB.prs.tab('feedback');
    await until(() => !CB.prs.busy() && !!q('.pp-readall') && !!q('.pp-sendall'), 8000, 'the Feedback tab read');
    check('prs.js:558 every PR\'s feedback read: Read all stands as "All read", off, saying so', off(q('.pp-readall')), ['All read', true, 'Every PR\'s feedback is read']);
    check('prs.js:562 nothing of others unresolved: Send stands as "Nothing to send", off, saying so', off(q('.pp-sendall')), ['Nothing to send', true, 'No unresolved comments of others to send']);
    check('prs.js:562 a click on "Nothing to send" asks nothing', await quiet(q('.pp-sendall')), true);
    const reads = ASKED.filter(a => a.route === 'feedback').length;
    check('prs.js:558 a click on "All read" reads nothing again', [await quiet(q('.pp-readall')), ASKED.filter(a => a.route === 'feedback').length], [true, reads]);

    // prs.js:620-630 a resolved thread: Include in round, Send to agent… and its mark stand off
    const resolved = qa('[data-pp-fc]').find(c => /^Resolved/.test(words(c)));
    resolved.click();
    await until(() => !!fbRow('T2'), 8000, 'the resolved thread');
    rowBtn(fbRow('T2')).click();
    await until(() => fbRow('T2').hasAttribute('data-open') && !!fbRow('T2').querySelector('[data-pp="toagent"]'), 8000, 'T2 opened');
    const act = a => fbRow('T2').querySelector(`.tp-btns [data-pp="${a}"]`);
    check('prs.js:621-622 a resolved thread: Include in round and Send to agent… stand, off, saying it is resolved',
      [off(act('toagent')), off(act('note'))], [['Include in round', true, 'This thread is resolved'], ['Send to agent…', true, 'This thread is resolved']]);
    const tri = fbRow('T2').querySelector('select.pp-tri');
    check('prs.js:625 its mark stands, off, saying resolved threads need nothing', tri && [tri.disabled, tri.title], [true, 'Resolved threads need nothing']);
    const drafts = () => (REVIEW.comments || []).length, d0 = drafts();
    check('prs.js:621-622 a click on that Include in round drafts nothing and sends nothing', [await quiet(act('toagent')), drafts()], [true, d0]);
    check('prs.js:623 a click on that Send to agent… opens no note', await quiet(act('note')), true);
    check('prs.js:621-623 its right click: Include in round and Send to agent… drawn off, why their second line; Show in editor on',
      [rowOf(ctx(fbRow('T2')), 'Include in round'), rowOf(MENU, 'Send to agent…'), rowOf(MENU, 'Show in editor')],
      [['Include in round', true, 'This thread is resolved'], ['Send to agent…', true, 'This thread is resolved'], ['Show in editor', false, '']]);

    // prs.js:620/800 a review (no line of code): Include in round and Show in editor off, Send on
    const R1 = { id: 'R1', kind: 'review', url: LIB + '#pullrequestreview-1', author: 'erin', at, body: 'Two things before this merges.', resolved: false, outdated: false, state: 'COMMENTED' };
    window.FB_ITEMS = url => (url === LIB ? [T2, R1] : []);
    await CB.prs.feedback();
    const reviews = () => qa('[data-pp-fc]').find(c => /^Reviews/.test(words(c)));
    await until(() => !CB.prs.busy() && !!reviews(), 8000, 'the Reviews chip');
    reviews().click();
    await until(() => !!fbRow('R1'), 8000, 'the review row');
    rowBtn(fbRow('R1')).click();
    await until(() => fbRow('R1').hasAttribute('data-open') && !!fbRow('R1').querySelector('[data-pp="toagent"]'), 8000, 'R1 opened');
    check('prs.js:621-622 a review, on no line of code: Include in round stands, off, saying Send to agent… instead; Send to agent… on',
      [off(fbRow('R1').querySelector('[data-pp="toagent"]')), [!!fbRow('R1').querySelector('[data-pp="note"]'), fbRow('R1').querySelector('[data-pp="note"]').disabled]],
      [['Include in round', true, 'Only a comment on a line of code goes in a round: Send to agent… instead'], [true, false]]);
    check('prs.js:621-622 the send now reads its one comment', [/^Send \d+ to agent…$/.test(words(q('.pp-sendall'))), q('.pp-sendall').disabled], [true, false]);
    check('prs.js:621-623 its right click: Include in round and Show in editor drawn off, saying it is on no line of code',
      [rowOf(ctx(fbRow('R1')), 'Include in round'), rowOf(MENU, 'Show in editor')], [['Include in round', true, 'It is on no line of code'], ['Show in editor', true, 'It is on no line of code']]);
    window.FB_ITEMS = null;
    CB.prs.tab('prs');

    // prs.js:478 one PR: the drill's ‹ › stand, off, saying so
    PRS.prs = [LIB];
    CB.prs.refresh();
    await drawn(1);
    rowBtn(entry(LIB)).click();
    await until(() => !!q('.pp-drill') && !!q('[data-pp-drill="next"]'), 8000, 'the drill');
    check('prs.js:477 one PR: Previous and Next stand, off, saying why', [off(q('[data-pp-drill="prev"]')).slice(1), off(q('[data-pp-drill="next"]')).slice(1), words(q('.pa-crumb .pa-q'))],
      [[true, 'This workspace has only one PR'], [true, 'This workspace has only one PR'], '1 of 1']);
    check('prs.js:477 a click on Next moves nothing', [await quiet(q('[data-pp-drill="next"]')), !!q('.pp-drill'), words(q('.pa-crumb .pa-q'))], [true, true, '1 of 1']);
    CB.prs.back();
    PRS.prs = ALL;
    CB.prs.refresh();
    await drawn(ALL.length);
    rowBtn(entry(LIB)).click();
    await until(() => !!q('.pp-drill') && !!q('[data-pp-drill="next"]'), 8000, 'the drill of five');
    check('prs.js:477 five PRs: Previous and Next on', [q('[data-pp-drill="prev"]').disabled, q('[data-pp-drill="next"]').disabled], [false, false]);
    CB.prs.back();
  } catch (err) { OUT.error = String(err && err.stack || err); }
  window.fetch = realFetch;
  check('the page threw no error', ERRORS, []);
  OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
  document.getElementById('out').textContent = JSON.stringify(OUT, null, 1);
})();
