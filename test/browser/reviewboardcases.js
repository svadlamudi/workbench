'use strict';
// reviewboardcases.js: the browser tests of the Board's Review mode (web/reviewboard.js), run in
// reviewboard.html (run.mjs): the mode switch drawing the review board in its host, one read of the
// list for it and the spaces read beside it, the lanes in their order with their counts and each
// group in its lane (a review space's in Reviewing, a merged one in Merged), an empty lane's hint, a
// card's words and rows, Open review workspace posting the review space and following it, Open and
// Run reviewer on the card a review space holds, a lane folding to a strip and back, the card's menu
// with Copy link and Remove from review board (dismissed in the store until it changes), Show removed
// and Restore, the bar: the Review mode's count, / and Esc on the search box, the search narrowing the
// lanes, a team chip bringing another team's PRs and Keep on review board keeping one, CI and its ✕,
// Drafts; Refresh asking for ?fresh=1; a PR's other reviews; the ticket's merged PRs and a space's
// closed PR from GET /api/prs/reviews/extra; then, the tickets placed in Jira, Card Parent folding a
// sub-task's card into its parent's and Rows Epic splitting the lanes into a folding row per epic;
// Unreviewed and Esc clearing it; a message announcing PRs pasted on the board starting a card of its
// PRs (one read by its link), a paste into the search box or without a PR link left be, Add PRs…
// reading a message, Add starting its card and Add & Start Review its review too, Start Review…, and
// Remove taking a pasted card off; Add Slack PRs in the bar's Add PRs, a Slack link pasted on the board filling
// it, Add reading the message into a card that keeps its link and then reacting to it (a reaction
// refused a toast), a read failing kept in the dialog; a card dragged onto a lane (each lane saying what a drop there
// does): kept in Waiting on author by hand, refused by Merged, its review started by Reviewing; Move to
// and Return to; Clean up counting the spaces whose PRs are all done, previewing each and cleaning up the
// checked ones; the header's toolbar keeping its controls apart at every width. It writes {cases:
// [{label, ok, got, want}], error} into #out.
(async () => {
  const OUT = { cases: [] };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 6000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(10); } return true; }
  // upon is until for what a change sets going: it answers in the microtask of the change (upon.js)
  const upon = (fn, ms = 6000, label) => window.upon(fn, ms).then(ok => { if (!ok && label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return ok; });
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const q = s => document.querySelector(s);
  const qa = s => [...document.querySelectorAll(s)];
  const words = el => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
  const lanes = () => qa('.rb-lane').map(l => [l.dataset.lane, words(l.querySelector('.lane-name')), words(l.querySelector('.lane-count')), [...l.querySelectorAll('.rb-card .bc-key')].map(words)]);
  const card = id => q(`.rb-card[data-id="rb:${id}"]`);
  const buttons = c => [...c.querySelectorAll('.bc-marks .tbtn')].map(words);
  const names = () => Object.fromEntries(qa('.rb-lane').map(l => [l.dataset.lane, [...l.querySelectorAll('.rb-card .bc-key')].map(words)]));
  const key = (el, k) => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
  const type = text => { const s = q('.rb-search-in'); s.value = text; s.dispatchEvent(new Event('input', { bubbles: true })); };
  const menuOf = id => { card(id).querySelector('[data-rb="menu"]').click(); return MENUS.pop(); };
  // a row hidden reads (label); one off, its why its second line, reads label (off) (w127e: never hidden by state)
  const labels = items => items.map(i => (typeof i === 'string' ? i : i.hidden ? `(${i.label})` : i.disabled ? `${i.label} (off)` : i.label));

  try {
    // ---- the one answer state (G-02): before its first list answers, the review board draws nothing for
    // 300ms, then three skeleton rows, at 3s "Still loading…", never a spinner line of its own words;
    // a failed first read says Can't load the reviews. with the server's words and Try again, which reads
    // once more (the read that then answers is the one the cases below count)
    HELD = [];
    CB.dash.show();
    CB.dash.setView('board');
    CB.dash.setBoardMode('review');
    const lanesBox = () => q('#dashReviewBoard .rb-lanes');
    const seen = () => ({ sk: lanesBox().querySelectorAll('.pa-sk').length, still: [...lanesBox().querySelectorAll('.pa-still')].map(words), own: qa('#dashReviewBoard .rb-empty, #dashReviewBoard .ld-spin').length });
    await until(() => HELD.length === 1 && lanesBox());
    check('G-02: Review asked, under 300ms: nothing drawn yet', seen(), { sk: 0, still: [], own: 0 });
    await sleep(400);
    check('G-02: at 400ms, three skeleton rows, and no Clean up count before the list: it keeps its place, off, Loading… (w127e)', [seen(), words(q('.rb-cleanup')), q('.rb-cleanup').disabled, q('.rb-cleanup').title], [{ sk: 3, still: [], own: 0 }, 'Loading…', true, 'Reading the review board…']);
    await sleep(2800);
    check('G-02: at 3.2s, "Still loading…" under them', seen(), { sk: 3, still: ['Still loading…'], own: 0 });
    HELD.shift().fail('boom');
    await until(() => lanesBox().querySelector('.pa-err'));
    const failed = lanesBox().querySelector('.pa-err');
    check('G-02: a first read answered 500 boom: Can\'t load the reviews., its words, Try again, no skeleton',
      [words(failed.querySelector('.l1 b')), words(failed.querySelector('.why')), !!failed.querySelector('[data-pa="retry"]'), seen().sk], ["Can't load the reviews.", 'boom', true, 0]);
    READS = 0;
    failed.querySelector('[data-pa="retry"]').click();
    await until(() => HELD.length === 1);
    check('G-02: Try again reads once more, the board back to its wait', [READS, !!lanesBox().querySelector('.pa-err')], [1, false]);
    HELD.shift().ok();
    HELD = null;
    await until(() => qa('.rb-card').length >= 4);
    check('Merged starts folded to its count, and the header has no Refresh but the review board\'s own',
      [q('.rb-lane[data-lane="merged"]').classList.contains('folded'), words(q('.rb-lane[data-lane="merged"] .lane-count')), qa('.bd-head .bd-refresh').length, qa('.rb-refresh').length], [true, '1', 0, 1]);
    const fb = q('.rb-fbtn'), pop = q('.rb-filters');
    check('Review mode has one toolbar: the bar in the header\'s one row, its filters behind Filters, in words',
      [!!q('.bd-head .rb-bar'), !!q('.rb-page .rb-bar'), Math.round(q('.bd-head').getBoundingClientRect().height), words(fb), getComputedStyle(q('.rb-fpop')).display], [true, false, 48, 'Filters', 'none']);
    fb.click();
    q('.rb-opt[data-rb="ci"][data-v="fail"]').click();
    check('Filters opens them under it, and says what is on', [pop.classList.contains('open'), getComputedStyle(q('.rb-fpop')).display, fb.getAttribute('aria-expanded'), words(fb)], [true, 'flex', 'true', 'Filters: CI failing']);
    q('.rb-opt[data-rb="ci"][data-v="all"]').click();
    document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    check('a press outside shuts them', [pop.classList.contains('open'), words(fb)], [false, 'Filters']);
    q('.rb-lane[data-lane="merged"] .lane-strip').click();
    await until(() => qa('.rb-card').length >= 5);
    check('Review reads the list once and the spaces beside it', [READS, SPACE_READS], [1, 1]);
    check('the lanes in their order, each group in the first lane of its PRs, a review space\'s in Reviewing', lanes(), [
      ['toreview', 'To review', '1', ['worker#7']],
      ['reviewing', 'Reviewing', '1', ['ABC-14']],
      ['rereview', 'Re-review', '1', ['ABC-12']],
      ['waiting', 'Waiting on author', '1', ['PROJ-123']],
      ['approved', 'Approved', '0', []],
      ['merged', 'Merged', '1', ['PROJ-200']],
    ]);
    check('an empty lane folds to a strip beside those holding cards, and its tooltip says why',
      [q('.rb-lane[data-lane="approved"]').classList.contains('folded'), q('.rb-lane[data-lane="approved"] .lane-strip').title, qa('.rb-lane.folded').map(l => l.dataset.lane)],
      [true, 'Approved: Nothing you approved is still open. Click to show the lane.', ['approved']]);
    q('.rb-lane[data-lane="approved"] .lane-strip').click();
    check('opened by hand it stays open and says why in the lane', [q('.rb-lane[data-lane="approved"]').classList.contains('folded'), words(q('.rb-lane[data-lane="approved"] .lane-empty'))], [false, 'Nothing you approved is still open.']);
    {
      // W117 C7 (W117b): a lane head is no state, so Approved and Merged have the neutral mark every lane has
      const grey = el => { const m = /rgba?\((\d+), (\d+), (\d+)/.exec(getComputedStyle(el).backgroundColor); return !!m && m[1] === m[2] && m[2] === m[3]; };
      check('W117b C7: the Approved and Merged lane heads are neutral',
        ['approved', 'merged'].map(l => { const m = q(`.rb-lane[data-lane="${l}"] .lane-head .lane-mark`); return [l, !!m && grey(m)]; }), [['approved', true], ['merged', true]]);
    }
    const abc = card('ABC-12');
    check('W117b K5: a card title too long for its two lines is cut where a word ends',
      await WORDCUT.fill(q('#dash'), abc.querySelector('.bc-title'), 'Remind customers of overdue invoices by email before the statement closes for the month'), { wclip: true, mid: [], cut: true });
    check('a card: its summary, team and authors, a row per PR, its key and Open review workspace', [
      words(abc.querySelector('.bc-title')), words(abc.querySelector('.bc-meta')), [...abc.querySelectorAll('.rb-ref')].map(words),
      [...abc.querySelectorAll('.rb-pr .dash-chip')].map(words), buttons(abc), [...abc.querySelectorAll('.bc-marks .tbtn')].map(b => b.disabled)], [
      'Page the export', 'Team Red · alice', ['worker#9', 'api#175', 'web#12'], ['approved', 'requested', 'pushed since'], ['Run reviewer', 'Open review workspace'], [true, false]]);
    // a merge is a moment (paneutil.when): the card's line says the moment, its chip the age
    check('a merged card says when it merged', [words(card('PROJ-200').querySelector('.rb-age')).replace(/^merged ((Sun|Mon|Tue|Wed|Thu|Fri|Sat) \d\d:\d\d|\d+h ago)$/, 'merged <when>'), words(card('PROJ-200').querySelector('.rb-merged'))], ['merged <when>', `${Math.floor((Date.now() - Date.parse(WED)) / 86400000)}d`]);
    check('the card a review space holds offers Run reviewer and Open', buttons(card('ABC-14')), ['Run reviewer', 'Open']);
    {
      // w127e: what a card's state rules out keeps its place, off, saying why; a click on it does nothing
      const run = abc.querySelector('[data-rb="run"]'), runs = RUNS.length;
      run.click();
      check('w127e: a card with no review workspace keeps Run reviewer, off, saying why; a click runs nothing', [run.disabled, run.title, RUNS.length - runs], [true, 'No review workspace yet: open the review workspace first', 0]);
      // offOf is a menu row as [label, its second line, its tooltip, whether it can run]
      const offOf = (items, label) => { const i = items.find(x => x && x.label === label); return i ? [i.label, i.disabled ? i.desc : '', i.disabled ? i.title : '', typeof i.action === 'function'] : null; };
      const m12 = menuOf('ABC-12'), m14 = menuOf('ABC-14'), m200 = menuOf('PROJ-200');
      check('w127e: off menu rows say why on their second line and as their tooltip, and run nothing', [
        offOf(m12, 'Run reviewer'), offOf(m12, 'Keep on Review board'), offOf(m12, m12.find(x => x && /^Return to /.test(x.label)).label), offOf(m14, 'Start review…'), offOf(m200, 'Start review…')], [
        ['Run reviewer', 'No review workspace yet: open the review workspace first', 'No review workspace yet: open the review workspace first', false],
        ['Keep on Review board', 'On the board for you already: no team chip brought it', 'On the board for you already: no team chip brought it', false],
        ['Return to Re-review', 'Not moved by hand: it is in the lane GitHub puts it in', 'Not moved by hand: it is in the lane GitHub puts it in', false],
        ['Start review…', 'Its review workspace exists: Open it', 'Its review workspace exists: Open it', false],
        ['Start review…', 'Its PRs merged: nothing to review', 'Its PRs merged: nothing to review', false]]);
    }

    // ---- the bar: the count, the search box, the team chips, CI and Drafts
    check('Review counts the PRs asking your review, the Reviews tab gone', [words(q('.bd-review-badge')), [...document.querySelectorAll('#dash .bd-tab')].map(e => e.dataset.view)],
      ['3', ['today', 'board', 'queue']]);
    check('the bar: the team chips counting what each brings, yours pressed; CI All, Card Ticket, Rows None; Drafts off', [
      qa('.rb-bar > .rb-chips .rb-chip').map(c => [words(c.querySelector('.bd-label')), words(c.querySelector('.rb-n')), c.getAttribute('aria-pressed')]),
      qa('.rb-opt[aria-pressed="true"]').map(words), q('.rb-drafts').checked, words(q('.rb-shown')), q('[data-rb="dismissed"]').disabled],
    [[['All', '8', 'false'], ['Team Red', '4', 'true'], ['Team Blue', '2', 'false'], ['No team', '2', 'false']], ['All', 'Ticket', 'None'], false, 'No removed PRs', true]);
    key(q('.rb-lanes'), '/');
    check('/ on the board takes its search box', document.activeElement === q('.rb-search-in'), true);
    type('abc-12');
    check('the search keeps the cards it matches, says how many of all, and the store keeps it', [names(), words(q('.rb-filter')), store.get('reviews.prefs').ticket], [
      { toreview: [], reviewing: [], rereview: ['ABC-12'], waiting: [], approved: [], merged: [] }, '1 of 5 cards', 'abc-12']);
    check('an empty lane says the filters hide its cards', [q('.rb-lane[data-lane="toreview"] .lane-strip').title, words(q('.rb-lane[data-lane="approved"] .lane-empty'))],
      ['To review: Nothing here matches the filters. Click to show the lane.', 'Nothing here matches the filters.']);
    key(q('.rb-search-in'), 'Escape');
    check('Esc clears it', [q('.rb-search-in').value, qa('.rb-card').length, q('.rb-filter')], ['', 5, null]);
    key(q('.rb-search-in'), 'Escape');
    check('and again leaves it for the lanes', document.activeElement === q('.rb-lanes'), true);
    type('dave');
    check('it matches an author too', names().waiting, ['PROJ-123']);
    type('');

    check('a narrow header\'s row keeps the pressed teams alone; the rest are with the filters',
      [qa('.rb-bar > .rb-chips .rb-chip').filter(c => c.getClientRects().length).map(c => words(c.querySelector('.bd-label'))), qa('.rb-popchips .rb-chip').length], [['Team Red'], 4]);
    q('.rb-fbtn').click();
    const blue = () => q('.rb-popchips .rb-chip[data-team="team-blue"]');
    blue().focus();
    blue().click();
    check('Team Blue brings its PRs onto the board, the chip pressed and kept', [names().toreview, q('.rb-chip[data-team="team-blue"]').getAttribute('aria-pressed'), store.get('reviews.prefs').teams,
      document.activeElement === blue()], [['PROJ-124', 'worker#7'], 'true', ['team-red', 'team-blue'], true]);
    q('.rb-fbtn').click();
    let items = menuOf('PROJ-124');
    check('a card a chip brings offers Keep on review board', labels(items).slice(-2), ['Keep on Review board', 'Remove from Review board']);
    items.find(i => i.label === 'Keep on Review board').action();
    check('Keep tracks its PRs', [Object.keys(store.get('reviews.tracked', {})), TOASTS.pop()], [['https://github.com/acme/web/pull/20'], 'Kept PROJ-124 on the review board']);
    q('.rb-chip[data-team="team-blue"]').click();
    check('it stays once the chip is let go', [names().toreview, labels(menuOf('PROJ-124')).slice(-2)], [['PROJ-124', 'worker#7'], ['Keep on Review board (off)', 'Remove from Review board']]);
    menuOf('PROJ-124').find(i => i.label === 'Remove from Review board').action();
    check('Remove untracks it, off the board', [names().toreview, store.get('reviews.tracked'), TOASTS.pop()], [['worker#7'], {}, 'Removed PROJ-124 from the review board']);
    q('.rb-chip[data-team="team-red"]').click();
    check('Z5-02: letting go of the last team pressed is All, every team\'s, never an empty board; your chip stays to press again',
      [names().toreview, q('.rb-chip[data-team="*"]').getAttribute('aria-pressed'), qa('.rb-bar > .rb-chips .rb-chip').filter(c => c.getClientRects().length).map(c => c.dataset.team)], [['PROJ-124', 'worker#11', 'worker#7'], 'true', ['*', 'team-red']]);
    q('.rb-chip[data-team="*"]').click();
    check('All let go is your team again', [names().toreview, store.get('reviews.prefs').teams], [['worker#7'], ['team-red']]);

    q('.rb-opt[data-v="fail"]').click();
    check('CI Fail keeps the cards of failing PRs, the merged lane aside', [names(), words(q('.rb-filter'))], [
      { toreview: [], reviewing: [], rereview: ['ABC-12'], waiting: ['PROJ-123'], approved: [], merged: ['PROJ-200'] }, '3 of 5 cards']);
    q('.rb-filter [data-rb="show-all"]').click();
    check('its ✕ shows every card again', [qa('.rb-card').length, store.get('reviews.prefs').ci], [5, 'all']);
    q('.rb-drafts').click();
    check('Drafts shows every draft', names().toreview, ['ABC-16', 'worker#7']);
    q('.rb-drafts').click();
    check('and off, only those asking your review', names().toreview, ['worker#7']);
    q('.rb-unreviewed').click();
    check('Unreviewed keeps the cards none of whose PRs anyone reviewed, says how many of all, and the store keeps it',
      [names(), words(q('.rb-filter')), store.get('reviews.prefs').unreviewed, q('.rb-unreviewed').checked],
    [{ toreview: ['worker#7'], reviewing: [], rereview: [], waiting: [], approved: [], merged: ['PROJ-200'] }, '2 of 5 cards', true, true]);
    key(q('.rb-lanes'), 'Escape');
    check('Esc on the board clears it with the search and CI', [q('.rb-unreviewed').checked, store.get('reviews.prefs').unreviewed, qa('.rb-card').length], [false, false, 5]);

    card('ABC-12').querySelector('[data-rb="open"]').click();
    await until(() => FOLLOWED.length === 1);
    check('Open review workspace posts the ticket\'s review space with its PRs, then follows it', [POSTS[0], FOLLOWED[0]], [{ path: '/api/askspaces', body: {
      kind: 'review', key: 'ABC-12', urls: ['https://github.com/acme/api/pull/175', 'https://github.com/acme/web/pull/12', 'https://github.com/acme/worker/pull/9'] } },
    '/home/you/code/spaces/review-abc-12']);
    await until(() => SPACE_READS === 2);
    check('and reads the spaces again at once', SPACE_READS, 2);

    card('ABC-14').querySelector('[data-rb="open"]').click();
    check('Open shows the space that holds it, marked an ask space first', [OPENED, MARKED], [[REVIEW_SPACE], [[REVIEW_SPACE, 'review']]]);
    card('ABC-14').querySelector('[data-rb="run"]').click();
    await until(() => RUNS.length === 1);
    check('Run reviewer starts the reviewer in that review space', RUNS, [REVIEW_SPACE]);

    q('.rb-lane[data-lane="toreview"] .lane-fold').click();
    check('Collapse folds a lane to a strip, which the store keeps', [q('.rb-lane[data-lane="toreview"]').classList.contains('folded'), qa('.rb-lane[data-lane="toreview"] .rb-card').length, store.get('reviewboard.folds')],
      [true, 0, { merged: false, approved: false, toreview: true }]);
    q('.rb-lane[data-lane="toreview"] .lane-strip').click();
    check('the strip unfolds it', [q('.rb-lane[data-lane="toreview"]').classList.contains('folded'), store.get('reviewboard.folds')], [false, { merged: false, approved: false, toreview: false }]);

    items = menuOf('https://github.com/acme/worker/pull/7');
    check('a card\'s menu: its space, Start Review…, Move to, each PR on GitHub, Copy link, Remove from review board', labels(items),
      ['Open review workspace', 'Start review…', 'Run reviewer (off)', '-', 'Move to', 'Return to To review (off)', '-', 'Open worker#7 on GitHub', 'Copy link', '(Open Slack message)', '-', 'Keep on Review board (off)', 'Remove from Review board']);
    items.find(i => i.label === 'Copy link').action();
    check('Copy link copies its link', COPIES, [['https://github.com/acme/worker/pull/7', 'the PR\'s link']]);
    items.find(i => i.label === 'Remove from Review board').action();
    check('Remove from review board takes it off, dismissed until it changes',
      [qa('.rb-lane[data-lane="toreview"] .rb-card').length, Object.keys(store.get('reviews.dismissed', {})), TOASTS.pop(), words(q('.bd-review-badge'))],
      [0, ['https://github.com/acme/worker/pull/7'], 'Removed worker#7 from the review board until it changes', '2']);
    q('[data-rb="dismissed"]').click();
    check('Show 1 removed PR brings it back, dimmed', [words(q('[data-rb="dismissed"]')), card('https://github.com/acme/worker/pull/7').classList.contains('rb-gone')], ['Hide 1 removed PR', true]);
    menuOf('https://github.com/acme/worker/pull/7').find(i => i.label === 'Restore to Review board').action();
    check('Restore puts it back on the board; the removed link keeps its place, off (w127e)', [store.get('reviews.dismissed'), card('https://github.com/acme/worker/pull/7').classList.contains('rb-gone'), words(q('[data-rb="dismissed"]')), q('[data-rb="dismissed"]').disabled, TOASTS.pop()],
      [{}, false, 'No removed PRs', true, 'Restored worker#7 to the review board']);

    q('[data-rb="refresh"]').click();
    await until(() => FRESH === 1);
    check('Refresh asks for the list fetched anew', [FRESH, READS], [1, 2]);

    // ---- Card and Rows, the tickets placed in Jira: ABC-14 a sub-task of ABC-12, in the epic ABC-1
    const epic = (key, summary) => ({ key, summary, type: 'Epic', epic: true });
    for (const pr of LIST.prs) {
      if (pr.key === 'ABC-12') pr.ticket = { ...pr.ticket, parent: epic('ABC-1', 'Exports'), epic: epic('ABC-1', 'Exports') };
      if (pr.key === 'ABC-14') pr.ticket = { ...pr.ticket, parent: { key: 'ABC-12', summary: 'Page the export', type: 'Story', epic: false }, epic: epic('ABC-1', 'Exports') };
      if (pr.key === 'PROJ-123') pr.ticket = { ...pr.ticket, parent: epic('PROJ-1', 'Billing'), epic: epic('PROJ-1', 'Billing') };
    }
    q('[data-rb="refresh"]').click();
    await until(() => READS === 3 && !q('.rb-refresh').disabled);
    check('Card and Rows start at Ticket and None', qa('.rb-opt[aria-pressed="true"]').map(b => `${b.dataset.rb}:${b.dataset.v}`), ['ci:all', 'card:ticket', 'rows:none']);
    q('.rb-opt[data-rb="card"][data-v="parent"]').click();
    check('Card Parent puts the sub-task\'s PR on its parent\'s card, naming the sub-task', [names().reviewing, names().rereview,
      [...card('ABC-12').querySelectorAll('.rb-pr')].map(r => words(r.querySelector('.rb-sub'))), store.get('reviews.prefs').card],
    [[], ['ABC-12'], ['ABC-14', '', '', ''], 'parent']);
    q('.rb-opt[data-rb="rows"][data-v="epic"]').click();
    const rows = () => qa('.rb-row').map(r => [r.dataset.row, words(r.querySelector('.rb-row-name')), words(r.querySelector('.rb-row-sum')), words(r.querySelector('.rb-row-n'))]);
    check('Rows Epic: a row per epic, the oldest first, No epic last, each with the six lanes', [rows(), qa('.rb-row[data-row="ABC-1"] .rb-lane').length,
      [...q('.rb-row[data-row="ABC-1"]').querySelectorAll('.rb-card .bc-key')].map(words), q('.rb-lanes').classList.contains('rb-swim')],
    [[['ABC-1', 'ABC-1', 'Exports', '1'], ['PROJ-1', 'PROJ-1', 'Billing', '1'], ['', 'No epic', '', '2']], 6, ['ABC-12'], true]);
    q('.rb-row[data-row="PROJ-1"] [data-rb="row-fold"]').click();
    check('a row folds to its head, which the store keeps', [qa('.rb-row[data-row="PROJ-1"] .rb-card').length, q('.rb-row[data-row="PROJ-1"] [data-rb="row-fold"]').getAttribute('aria-expanded'),
      store.get('reviewboard.rowFolds')], [0, 'false', { 'epic:PROJ-1': true }]);
    q('.rb-row[data-row="PROJ-1"] [data-rb="row-fold"]').click();
    check('and unfolds', [qa('.rb-row[data-row="PROJ-1"] .rb-card').length, store.get('reviewboard.rowFolds')], [1, {}]);
    q('.rb-opt[data-rb="rows"][data-v="team"]').click();
    check('Rows Team: yours first, No team last', rows().map(r => r[1]), ['Team Red', 'Team Blue', 'No team']);
    q('.rb-opt[data-rb="rows"][data-v="none"]').click();
    q('.rb-opt[data-rb="card"][data-v="ticket"]').click();
    check('None and Ticket bring the plain lanes back', [q('.rb-lanes').classList.contains('rb-swim'), qa('.rb-row').length, names().reviewing], [false, 0, ['ABC-14']]);

    // ---- others' reviews, and what GET /api/prs/reviews/extra adds
    const revs = (id, n) => { const row = [...card(id).querySelectorAll('.rb-pr')].find(r => words(r.querySelector('.rb-ref')) === n); const m = row && row.querySelector('.rb-revs');
      return m ? [m.title, [...m.querySelectorAll('.rb-rv')].map(x => `${x.dataset.tone}:${words(x)}`)] : null; };
    check('a PR\'s row counts who else approved or asked for changes, their names in the tooltip', revs('ABC-12', 'api#175'),
      ['Approved by carol · Changes requested by dave', ['ok:1', 'warn:1']]);
    check('GitHub\'s decision stands in while no review is listed; none, no marks', [revs('ABC-14', 'api#180'), revs('ABC-12', 'worker#9')],
      [['Approved on GitHub', ['ok:']], null]);
    check('the board asks after its cards\' keys', EXTRA_ASKS.length > 0 && EXTRA_ASKS[EXTRA_ASKS.length - 1].keys.includes('ABC-12'), true);
    MARKS.push({ kind: 'pr', url: 'https://github.com/acme/api/pull/190', path: '/home/you/code/spaces/pr-190' });
    EXTRA.push({ url: 'https://github.com/acme/web/pull/40', repo: 'acme/web', number: 40, title: 'ABC-12: Page the rest', author: 'erin', created: ago(9000), updated: ago(2880),
      additions: 5, deletions: 1, files: 1, key: 'ABC-12', ticket: null, team: { id: 'team-red', name: 'Team Red' }, mine: false, section: 'merged', merged: ago(2880), closed: '',
      reviews: [{ login: 'frank', state: 'APPROVED', at: ago(3000) }] },
    { url: 'https://github.com/acme/api/pull/190', repo: 'acme/api', number: 190, title: 'ABC-30: Drop it', author: 'bob', created: ago(9000), updated: ago(1440),
      additions: 2, deletions: 2, files: 1, key: 'ABC-30', ticket: { summary: 'Drop the old export' }, team: { id: 'team-red', name: 'Team Red' }, mine: false, section: 'merged', merged: '', closed: ago(1440), reviews: [] });
    q('[data-rb="refresh"]').click();
    await until(() => EXTRA_ASKS.some(x => x.urls.includes('https://github.com/acme/api/pull/190')) && !!card('ABC-30'));
    const web40 = [...card('ABC-12').querySelectorAll('.rb-pr')].find(r => words(r.querySelector('.rb-ref')) === 'web#40');
    check('the ticket\'s merged PR you did not review rides on its card, marked merged, with its reviews', [words(web40.querySelector('.rb-gonemark')),
      /you did not review/.test(web40.querySelector('.rb-gonemark').title), web40.querySelector('.rb-revs').title], ['merged', true, 'Approved by frank']);
    check('a PR a space holds that closed stays on the board in Merged, marked closed', [names().merged, words(card('ABC-30').querySelector('.rb-gonemark')),
      words(card('ABC-30').querySelector('.rb-age')).replace(/^closed ((Sun|Mon|Tue|Wed|Thu|Fri|Sat) \d\d:\d\d|\d+h ago)$/, 'closed <when>')], [['ABC-30', 'PROJ-200'], 'closed', 'closed <when>']);

    // ---- a message announcing PRs, pasted on the board or into Add PRs…
    EXTRA.push({ url: 'https://github.com/acme/lib/pull/5', repo: 'acme/lib', number: 5, title: 'Widget lib', author: 'carol', created: ago(600), updated: ago(60),
      additions: 1, deletions: 1, files: 1, key: '', ticket: null, team: { id: '', name: '' }, mine: false, section: 'other', merged: '', closed: '', reviews: [] });
    const paste = (el, text) => { const dt = new DataTransfer(); dt.setData('text/plain', text); const ev = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }); el.dispatchEvent(ev); return ev.defaultPrevented; };
    const asks = EXTRA_ASKS.length;
    const left = document.createElement('div');
    left.className = 'modal hidden'; // as the artifacts' lightbox stays once shown: a dialog closed does not stop a paste
    document.body.appendChild(left);
    const pasteTook = paste(q('.rb-lanes'), '[NEW-7]: Ship the widget\nWeb: https://github.com/acme/web/pull/20\nLib: <https://github.com/acme/lib/pull/5|lib#5>');
    await until(() => !!q('.modal.rb-paste') && q('.modal.rb-paste').dataset.read === 'read');
    check('a paste of a message linking PRs on the board is taken, fills Add PRs and is read at once: a row each, GitHub\'s title and facts where it answered, the card\'s name where not; Add & Start Review ready', [
      pasteTook, q('.modal.rb-paste textarea').value.split('\n')[0], q('.modal.rb-paste .rb-paste-read').innerText.split('\n'), words(document.activeElement)],
    [true, '[NEW-7]: Ship the widget', ['Found', '2 pull requests · 1 card', 'web#20', 'NEW-7 Ship the widget', 'Not found on GitHub · added as a link', 'lib#5', 'Widget lib', 'carol · open · +1 −1 · No CI'], 'Add & start review']);
    TOASTS.length = 0;
    q('.modal.rb-paste .add').click();
    await until(() => !!q('.modal.rb-paste') && q('.modal.rb-paste').dataset.state === 'done' && !!card('NEW-7') && !card('NEW-7').dataset.add && card('NEW-7').querySelectorAll('.rb-pr').length === 2);
    check('Add keeps the dialog, the add\'s now, which says it added them; it starts no review', [words(q('.modal.rb-paste .jb-t')), REVIEW_DIALOGS.length], ['Added 2 PRs to the review board', 0]);
    key(q('.modal.rb-paste'), 'Escape');
    const addPost = POSTS.filter(x => x.path === '/api/reviews/adds').pop();
    check('Add keeps it in the store as a card of its PRs, which the server reads in the background, no toast; a PR GitHub has none at is added as a link',
      [store.get('reviews.pasted').map(g => [g.key, g.title, g.urls]), addPost.body.groups.map(g => g.urls), addPost.body.start, TOASTS, [...card('NEW-7').querySelectorAll('.rb-ref')].map(words)],
      [[['NEW-7', 'Ship the widget', ['https://github.com/acme/web/pull/20', 'https://github.com/acme/lib/pull/5']]], [['https://github.com/acme/web/pull/20', 'https://github.com/acme/lib/pull/5']], false, [], ['web#20', 'lib#5']]);
    await until(() => EXTRA_ASKS.length > asks && !!card('NEW-7') && card('NEW-7').querySelectorAll('.rb-pr').length === 2);
    check('the board asks after its link and key, and its card holds another team\'s PR and the one read by its link',
      [EXTRA_ASKS[EXTRA_ASKS.length - 1].urls.includes('https://github.com/acme/lib/pull/5'), EXTRA_ASKS[EXTRA_ASKS.length - 1].keys.includes('NEW-7'),
        words(card('NEW-7').querySelector('.bc-title')), [...card('NEW-7').querySelectorAll('.rb-ref')].map(words), names().toreview],
    [true, true, 'Ship the widget', ['web#20', 'lib#5'], ['NEW-7', 'worker#7']]);
    menuOf('NEW-7').find(i => i.label === 'Start review…').action();
    check('Start Review… fills Open review workspace with its key and PRs', REVIEW_DIALOGS.pop(), { key: 'NEW-7', urls: ['https://github.com/acme/web/pull/20', 'https://github.com/acme/lib/pull/5'] });
    check('a paste into the search box, or without a PR link, is left be', [paste(q('.rb-search-in'), 'https://github.com/acme/web/pull/1'), paste(q('.rb-lanes'), 'PROJ-1 soon'),
      !!q('.modal.rb-paste')], [false, false, false]);
    q('[data-rb="add"]').click();
    const dlg = q('.modal.rb-paste');
    check('Add PRs shows a box for the message, Add and Add & Start Review off while it links no PR', [!!dlg, document.activeElement === dlg.querySelector('textarea'),
      dlg.querySelector('.add').disabled, dlg.querySelector('.ok').disabled, q('#modalBack').classList.contains('hidden')], [true, true, true, true, false]);
    const box = dlg.querySelector('textarea');
    // a3-53: an empty box shows its hint as plain text, and no warning in the footer
    check('before anything is typed the hint is plain text under the box and the footer warns of nothing', [words(dlg.querySelector('.rb-paste-read .wm-hint')), dlg.querySelector('.rb-paste-read .wm-hint').dataset.tone || '', !!dlg.querySelector('.wm-fnote'), dlg.querySelector('.rb-run-row').classList.contains('hidden')],
      ['Paste the message that announces the pull requests, just their links, or a Slack message link.', '', false, true]);
    box.value = 'Review please\nhttps://github.com/acme/worker/pull/11';
    box.dispatchEvent(new Event('input', { bubbles: true }));
    await until(() => dlg.dataset.read === 'read');
    check('it says what it reads of it, a line each, and offers Run the reviewer, ticked', [dlg.querySelector('.rb-paste-read').innerText.split('\n'), dlg.querySelector('.ok').disabled, dlg.querySelector('.rb-run-row').classList.contains('hidden'), dlg.querySelector('.rb-run').checked],
      [['Found', '1 pull request · 1 card', 'worker#11', 'Review please', 'Not found on GitHub · added as a link'], false, false, true]);
    // a3-54: Add & start review starts at once: no second dialog. a3-55: a failure comes back here, in plain words
    const dialogsWas = REVIEW_DIALOGS.length, startedWas = STARTED.length, runsWas = RUNS.length;
    START_FAIL = 'the origin of ~/code/worker is no GitHub repo, so it has no worker#11';
    TOASTS.length = 0;
    TOAST_ACTS.length = 0;
    dlg.querySelector('.rb-run').click();
    dlg.querySelector('.ok').click();
    const wcard = () => card('paste:https://github.com/acme/worker/pull/11');
    await until(() => !!wcard() && wcard().dataset.add === 'failed' && dlg.dataset.state === 'failed');
    const startWhy = 'The review could not start: your clone ~/code/worker does not point at GitHub, so its pull request cannot be fetched. Point its origin at the GitHub repo, then start again.';
    check('a start that failed, watched, is said in the dialog with Close and Try again, no second dialog and no toast; on its card in plain words with what to do, Retry and Remove',
      [words(dlg.querySelector('.jb-t')), [...dlg.querySelectorAll('.row-btns .btn')].map(words), REVIEW_DIALOGS.length - dialogsWas, words(wcard().querySelector('.rb-addwhy')), [...wcard().querySelectorAll('.rb-addacts .tbtn')].map(words), TOASTS, TOAST_ACTS.map(x => x.label)],
      [`Review please: ${startWhy}`, ['Close', 'Try again'], 0, startWhy, ['Retry', 'Remove'], [], []]);
    key(dlg, 'Escape');
    check('Esc is Close', [!!q('.modal.rb-paste'), q('#modalBack').classList.contains('hidden')], [false, true]);
    START_FAIL = '';
    wcard().querySelector('[data-rb="add-retry"]').click();
    await until(() => STARTED.length === startedWas + 2 && !!wcard() && !wcard().dataset.add);
    check('its Retry starts it: the card named by its PR as it has no key, its review under a no-ticket key, no reviewer while unticked', [
      words(wcard().querySelector('.bc-title')), STARTED.slice(startedWas).map(r => [r.key, r.urls]), REVIEW_DIALOGS.length - dialogsWas, RUNS.length - runsWas],
    ['Review please', [['nt-review-please', ['https://github.com/acme/worker/pull/11']], ['nt-review-please', ['https://github.com/acme/worker/pull/11']]], 0, 0]);
    await until(() => CB.activity.of({ kind: 'job', name: 'review.add' }).every(r => r.state === 'done'));
    STARTED.length = startedWas;
    TOASTS.length = 0;
    menuOf('NEW-7').find(i => i.label === 'Remove from Review board').action();
    check('Remove takes a pasted card off and out of the store', [!!card('NEW-7'), store.get('reviews.pasted').map(g => g.title)], [false, ['Review please']]);

    // ---- Add Slack PRs: a Slack message's link, read by the server into a card that keeps it
    const SLINK = 'https://acme.slack.com/archives/C0123ABCD/p1700000000123456';
    check('Z5-07: the profile has Add Slack PRs, which is the bar\'s one Add PRs, its tooltip naming Slack links: no second button opens the same dialog',
      [qa('.rb-bar [data-rb^="add"]').map(b => words(b)), /Slack message's link works too/.test(q('.rb-addprs').title)], [['Add PRs'], true]);
    SLACK.read = [200, { link: SLINK, channel: 'C0123ABCD', ts: '1700000000.123456', text: '[NEW-9]: From chat\nLib: https://github.com/acme/lib/pull/5', prs: ['https://github.com/acme/lib/pull/5'], react: true }];
    SLACK.react = [502, { error: 'cannot add :eyes: to the Slack message: missing_scope' }];
    const posts = POSTS.length;
    const slackTook = paste(q('.rb-lanes'), ` ${SLINK}?cid=C0123ABCD `);
    await until(() => !!q('.modal.rb-paste') && q('.modal.rb-paste').dataset.read === 'read');
    check('a Slack message\'s link pasted on the board fills the one Add PRs box, which reads the message at once and lists its PRs, Add & start review ready', [slackTook,
      q('.modal.rb-paste .rb-paste-text').value, q('.modal.rb-paste').dataset.kind, q('.modal.rb-paste .rb-paste-read').innerText.split('\n'), words(document.activeElement), qa('.modal.rb-paste').length],
    [true, SLINK, 'slack', ['Found', '1 pull request · 1 card', 'lib#5', 'Widget lib', 'carol · open · +1 −1 · No CI'], 'Add & start review', 1]);
    check('the Add PRs dialog has the one anatomy, M wide and centred: icon tile, ✕, ghost Cancel with esc, Add only with ⇧⌘↵, the one orange action with ⌘↵', wmAnatomy(q('.modal.rb-paste')),
      { tile: true, title: true, x: true, red: false, buttons: [['Cancel', 'cancel', 'Esc'], ['Add only', 'secondary', '⇧⌘↵'], ['Add & start review', 'action', '⌘↵']], coloured: 1, width: 480, inside: true, centred: true });
    const slackToasts = TOASTS.length;
    q('.modal.rb-paste .add').click();
    await until(() => !!card('NEW-9') && !!q('.modal.rb-paste .jb-also'));
    check('Add hands the server the message read, its cards keeping the link, and the reaction it asked for; a reaction refused is said in the dialog watching it, the card stays', [
      POSTS.slice(posts).map(x => [x.path, x.body.link || x.body.slack]), POSTS.slice(posts).pop().body.react, words(q('.modal.rb-paste .jb-also')), store.get('reviews.pasted').find(g => g.key === 'NEW-9'),
      card('NEW-9').querySelector('.rb-slack').getAttribute('href'), TOASTS.slice(slackToasts), REVIEW_DIALOGS.length],
    [[['/api/reviews/slack', SLINK], ['/api/reviews/adds', SLINK]], true, 'The cards are on the board, but cannot add :eyes: to the Slack message: missing_scope',
      { key: 'NEW-9', title: 'From chat', urls: ['https://github.com/acme/lib/pull/5'], at: store.get('reviews.pasted').find(g => g.key === 'NEW-9').at, slack: SLINK },
      SLINK, [], 0]);
    key(q('.modal.rb-paste'), 'Escape');
    items = menuOf('NEW-9');
    check('its menu opens the Slack message', labels(items).includes('Open Slack message'), true);
    items.find(i => i.label === 'Remove from Review board').action();
    q('[data-rb="add"]').click();
    const sd = q('.modal.rb-paste'), link = sd.querySelector('.rb-paste-text');
    link.value = 'https://github.com/acme/web/pull/1';
    link.dispatchEvent(new Event('input', { bubbles: true }));
    await until(() => sd.dataset.read === 'read');
    check('Add Slack PRs is the same box: a PR link in it is found as a pull request, not a Slack link', [document.activeElement === link, sd.dataset.kind, qa('.modal.rb-paste .rb-found b').map(words), sd.querySelector('.ok').disabled],
      [true, 'paste', ['web#1'], false]);
    sd.querySelector('.rb-found input').click();
    check('unticking its only pull request turns both actions off, the footer saying why, the action without its key', [sd.querySelector('.add').disabled, sd.querySelector('.ok').disabled, words(sd.querySelector('.wm-fl')), wmAnatomy(sd).buttons.map(b => b[2])],
      [true, true, 'Tick a pull request to add', ['Esc', '', '']]);
    link.value = SLINK;
    link.dispatchEvent(new Event('input', { bubbles: true }));
    SLACK.read = [502, { error: 'the message could not be read: not_in_channel' }];
    await until(() => sd.dataset.read === 'failed');
    check('a read that failed says why in the dialog, with Try again; both actions stay on, as the add reads it itself', [words(sd.querySelector('.rb-paste-read .wm-hint')), words(sd.querySelector('.rb-paste-read [data-pa="retry"]')), !!q('.modal.rb-paste'),
      sd.querySelector('.ok').disabled, sd.querySelector('.add').disabled, REVIEW_DIALOGS.length, !!card('NEW-9')],
      ['Cannot read the message: the message could not be read: not_in_channel', 'Try again', true, false, false, 0, false]);
    SLACK.read = [424, { error: 'the MCP server plugin:acme-ctx:ctx needs you to sign in: run /mcp in a Claude Code terminal, sign in to it, then try again',
      mcp: { server: 'plugin:acme-ctx:ctx', status: 'needs-auth' } }];
    const signInPosts = POSTS.length, signInToasts = TOASTS.length;
    sd.querySelector('.rb-paste-read [data-pa="retry"]').click();
    await until(() => sd.dataset.read === 'failed' && /Sign in to/.test(words(sd.querySelector('.rb-paste-read'))));
    check('a read whose MCP server needs sign-in says so once, names /mcp, and leaves both actions ready', [words(sd.querySelector('.rb-paste-read .wm-hint')), !!q('.modal.rb-paste'),
      sd.querySelector('.ok').disabled, sd.querySelector('.add').disabled, POSTS.length - signInPosts, TOASTS.slice(signInToasts)],
    ['Sign in to plugin:acme-ctx:ctx to read Slack. Run /mcp in a Claude Code terminal, sign in, then try again.', true, false, false, 1, []]);
    const signIn = sd.querySelector('.rb-paste-read .wm-hint'), signInRead = sd.querySelector('.rb-paste-read');
    check('in the 480px dialog the sign-in line takes two lines and nothing spills', [Math.round(sd.getBoundingClientRect().width),
      Math.round(signIn.getBoundingClientRect().height / parseFloat(getComputedStyle(signIn).lineHeight)), signInRead.scrollWidth <= signInRead.clientWidth], [480, 2, true]);
    key(link, 'Escape');
    check('Esc closes it', [!!q('.modal.rb-paste'), q('#modalBack').classList.contains('hidden')], [false, true]);

    SLACK.read = [200, { link: SLINK, channel: 'C0123ABCD', ts: '1700000000.123456', react: false, prs: [],
      text: 'Still need approvals:\n[NEW-11]: First thing\n• github.com/acme/lib/pull/11\n[NEW-12]: Second thing\n• github.com/acme/lib/pull/12\n• github.com/acme/web/pull/12' }];
    for (const n of [11, 12]) EXTRA.push({ url: `https://github.com/acme/lib/pull/${n}`, repo: 'acme/lib', number: n, title: `Lib ${n}`, author: 'carol', created: ago(600), updated: ago(60),
      additions: 1, deletions: 1, files: 1, key: '', ticket: null, team: { id: '', name: '' }, mine: false, section: 'other', merged: '', closed: '', reviews: [] });
    const runs = RUNS.length, extraAsks = EXTRA_ASKS.length;
    q('[data-rb="add"]').click();
    q('.modal.rb-paste .rb-paste-text').value = SLINK;
    q('.modal.rb-paste .rb-paste-text').dispatchEvent(new Event('input', { bubbles: true }));
    await until(() => q('.modal.rb-paste').dataset.read === 'read');
    q('.modal.rb-paste .ok').click();
    await until(() => STARTED.length >= 2 && RUNS.length >= runs + 2 && !!card('NEW-11') && !!card('NEW-12') && !card('NEW-11').dataset.add && !card('NEW-12').dataset.add && q('.modal.rb-paste').dataset.state === 'done');
    check('a message announcing two tickets is a card each, both keeping the link, and Add & Start Review starts each one\'s review space and reviewer without the dialog; web#12, on ABC-12\'s card by the list, moves to NEW-12\'s as the dialog showed it', [
      store.get('reviews.pasted').filter(g => /^NEW-1[12]$/.test(g.key)).map(g => [g.key, g.title, g.urls, g.slack]), words(q('.modal.rb-paste .jb-t')) === 'Started 2 reviews: NEW-11, NEW-12',
      STARTED.map(r => [r.key, r.urls]), RUNS.slice(runs), REVIEW_DIALOGS.length, extraAsks <= EXTRA_ASKS.length],
    [[['NEW-11', 'First thing', ['https://github.com/acme/lib/pull/11'], SLINK], ['NEW-12', 'Second thing', ['https://github.com/acme/lib/pull/12', 'https://github.com/acme/web/pull/12'], SLINK]],
      true, [['NEW-11', ['https://github.com/acme/lib/pull/11']], ['NEW-12', ['https://github.com/acme/lib/pull/12', 'https://github.com/acme/web/pull/12']]],
      ['/home/you/code/spaces/review-new-11', '/home/you/code/spaces/review-new-12'], 0, true]);
    key(q('.modal.rb-paste'), 'Escape');
    menuOf('NEW-11').find(i => i.label === 'Remove from Review board').action();
    check('removing one ticket\'s card leaves the other\'s', [!!card('NEW-11'), qa('.rb-card').map(c => c.dataset.id).filter(x => /NEW-1[12]|lib\/pull\/12|web\/pull\/12/.test(x))], [false, ['rb:NEW-12']]);
    menuOf('NEW-12').find(i => i.label === 'Remove from Review board').action();

    for (const n of [13, 14]) EXTRA.push({ url: `https://github.com/acme/lib/pull/${n}`, repo: 'acme/lib', number: n, title: `Lib ${n}`, author: 'carol', created: ago(600), updated: ago(60),
      additions: 1, deletions: 1, files: 1, key: '', ticket: null, team: { id: '', name: '' }, mine: false, section: 'other', merged: '', closed: '', reviews: [] });
    const slackKey = async (n, shift) => {
      SLACK.read = [200, { link: SLINK, channel: 'C0123ABCD', ts: '1700000000.123456', react: false, prs: [], text: `[NEW-${n}]: Keyed\n• github.com/acme/lib/pull/${n}` }];
      q('[data-rb="add"]').click();
      const box = q('.modal.rb-paste .rb-paste-text');
      box.value = SLINK;
      box.dispatchEvent(new Event('input', { bubbles: true }));
      await until(() => q('.modal.rb-paste').dataset.read === 'read');
      box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, shiftKey: shift, bubbles: true, cancelable: true }));
      await until(() => !!q('.modal.rb-paste') && q('.modal.rb-paste').dataset.state === 'done' && !!card(`NEW-${n}`) && !card(`NEW-${n}`).dataset.add);
      key(q('.modal.rb-paste'), 'Escape');
    };
    const started = STARTED.length;
    await slackKey(13, false);
    check('⌘↵ in the box is Add & start review, the action', STARTED.slice(started).map(r => r.key), ['NEW-13']);
    await slackKey(14, true);
    check('⇧⌘↵ is Add only', [STARTED.slice(started).map(r => r.key), !!card('NEW-14')], [['NEW-13'], true]);
    for (const n of [13, 14]) menuOf(`NEW-${n}`).find(i => i.label === 'Remove from Review board').action();

    // ---- Add PRs reads what lands in it at once (r14): the loading contract, then the PRs as GitHub
    // has them; the guidance for the reviewer goes with Add & start review
    const API90 = 'https://github.com/acme/api/pull/90', WEB91 = 'https://github.com/acme/web/pull/91';
    EXTRA.push({ url: API90, repo: 'acme/api', number: 90, title: 'Migrate the ledger', author: 'dana', created: ago(600), updated: ago(60), additions: 120, deletions: 4, files: 6, draft: true, ci: 'fail',
      key: '', ticket: null, team: { id: '', name: '' }, mine: false, section: 'other', merged: '', closed: '', reviews: [] },
    { url: WEB91, repo: 'acme/web', number: 91, title: 'Show the ledger', author: 'erin', created: ago(600), updated: ago(60), additions: 8, deletions: 2, files: 1, ci: 'pass',
      key: '', ticket: null, team: { id: '', name: '' }, mine: false, section: 'merged', merged: ago(30), closed: '', reviews: [] });
    const input = el => el.dispatchEvent(new Event('input', { bubbles: true }));
    const slackReads = () => POSTS.filter(p => p.path === '/api/reviews/slack').length;
    const foundRows = () => qa('.modal.rb-paste .rb-found:not(.mo-ghost *)').map(r => [`${words(r.querySelector('.rb-f1 b'))} ${words(r.querySelector('.rb-f1 .wm-t'))}`, words(r.querySelector('.rb-f2')), r.querySelector('input').checked]);
    SLACK.read = [200, { link: SLINK, channel: 'C0123ABCD', ts: '1700000000.123456', react: false, prs: [], text: `[NEW-20]: Guided\n• ${API90}\n• ${WEB91}` }];
    SLACK.held = [];
    q('[data-rb="add"]').click();
    const gd = q('.modal.rb-paste'), gbox = gd.querySelector('.rb-paste-text'), guide = gd.querySelector('.rb-guide');
    check('r14 empty: the hint alone; no guidance field, nothing read', [words(gd.querySelector('.rb-paste-read')), guide.closest('.rb-rl').classList.contains('hidden'), gd.dataset.read],
      ['Paste the message that announces the pull requests, just their links, or a Slack message link.', true, '']);
    // the dialog's quiet window and its stages are timers on its own clock (Date.now() and setTimeout), so
    // the cases read them there, not by a wall-clock wait that load stretches or a timer firing a hair
    // early shortens: each timer the page sets is logged with when it is due, and with what its firing
    // changed (a read sent, the reading section, Still reading…)
    const realTimeout = window.setTimeout, timers = [];
    const stateNow = () => ({ reads: slackReads(), reading: !!gd.querySelector('.rb-paste-read [data-k="reading"]:not(.mo-ghost):not([data-wait])'), still: !!gd.querySelector('.rb-still') });
    window.setTimeout = (fn, ms = 0, ...args) => {
      const t = { ms, due: Date.now() + Math.max(0, Number(ms) || 0), fired: false, before: null, after: null };
      timers.push(t);
      return realTimeout(() => { t.before = stateNow(); t.fired = true; if (typeof fn === 'function') fn(...args); t.after = stateNow(); }, ms);
    };
    const firedTo = what => timers.find(t => t.fired && !t.before[what] && (what === 'reads' ? t.after.reads > t.before.reads : t.after[what]));
    const slackReads0 = slackReads();
    try {
      gbox.value = SLINK;
      input(gbox);
      const quietSec = gd.querySelector('.rb-paste-read [data-k="reading"]');
      const at0 = [slackReads() - slackReads0, !!quietSec && quietSec.dataset.wait, !!quietSec && getComputedStyle(quietSec.querySelector('.pa-sks')).visibility];
      const typedAt = Date.now(), fromType = timers.length;
      gbox.value = ` ${SLINK} `;
      input(gbox);
      await until(() => SLACK.held.length === 1);
      await until(() => !!gd.querySelector('.rb-paste-read [data-k="reading"]:not([data-wait]) .pa-sks'));
      const readTimer = timers.find(t => t.fired && t.after.reads > t.before.reads), readingTimer = timers.find(t => t.fired && !t.before.reading && t.after.reading);
      check('r14 a Slack link pasted: nothing shown and nothing read under 300ms (the section\'s room kept, nothing drawn), then one read (typing on reads once), its section saying Reading the thread… over the skeleton of its rows',
        [at0, !!readTimer && timers.indexOf(readTimer) >= fromType && readTimer.due - typedAt >= 300 && readTimer.before.reads === slackReads0, slackReads() - slackReads0,
          [!!readingTimer, !!readingTimer && readingTimer.due - typedAt >= 300, !!readingTimer && readingTimer.before.still], words(gd.querySelector('[data-k="reading"] .wm-lbl')), gd.dataset.read],
        [[0, 'all', 'hidden'], true, 1, [true, true, false], 'Reading the thread…', 'reading']);
      check('add-bg: while the message is read both Add buttons are on, as the add reads it in the background; the footer warns of nothing', [gd.querySelector('.add').disabled, gd.querySelector('.ok').disabled, words(gd.querySelector('.wm-fl'))], [false, false, '']);
      await until(() => !!gd.querySelector('.rb-still'), 8000);
      const stillTimer = firedTo('still');
      check('r14 at 3s the section says Still reading…, the skeleton kept', [words(gd.querySelector('.rb-still')), !!stillTimer && stillTimer.due - typedAt >= 3000, !!gd.querySelector('[data-k="reading"] .pa-sks')], ['Still reading…', true, true]);
    } finally { window.setTimeout = realTimeout; }
    SLACK.held.shift()();
    SLACK.held = null;
    await until(() => gd.dataset.read === 'read');
    check('r14 read: a row per pull request, repo#n and title over its author, state, size (+/−) and CI, each ticked; the reading section gone',
      [foundRows(), qa('.modal.rb-paste .rb-found').map(r => [r.querySelector('.rb-fs').dataset.state, r.querySelector('.rb-fci').dataset.tone]), !!gd.querySelector('[data-k="reading"]:not(.mo-ghost)')],
      [[['api#90 Migrate the ledger', 'dana · draft · +120 −4 · CI failing', true], ['web#91 Show the ledger', 'erin · merged · +8 −2 · CI passing', true]], [['draft', 'bad'], ['merged', 'ok']], false]);
    { // W119c: a found PR's title and its facts too long for the row are cut where a word ends, at the
      // dialog's width in a 1440px window and at a 412px phone's (396px, the dialog edge to edge)
      const row = gd.querySelector(`.rb-found[data-url="${API90}"]`), t = row.querySelector('.rb-f1 .wm-t'), f2 = row.querySelector('.rb-f2');
      const TITLE = 'PROJ-9: Remind customers of overdue invoices by email once a week until they pay', widthWas = gd.style.width, at = {};
      for (const [name, w] of [['1440', ''], ['412', '396px']]) {
        gd.style.width = w;
        at[name] = [await WORDCUT.fill(gd, t, TITLE), await WORDCUT.fill(gd, f2, 'PROJ-9 · dana-the-reviewer · draft · +1200 −400 · CI failing on the ledger migration tests')];
      }
      gd.style.width = widthWas;
      check('W119c: in Add PRs, a found PR\'s title and its facts too long for the row are cut where a word ends ("PROJ-9: Remind customers of overdue…", not "…overdue i…"), at 1440 and at 412',
        at, { 1440: [{ wclip: true, mid: [], cut: true }, { wclip: true, mid: [], cut: true }], 412: [{ wclip: true, mid: [], cut: true }, { wclip: true, mid: [], cut: true }] });
    }
    check('r14 the guidance for the reviewer shows with Run the reviewer: empty, one line high, saying what it is for', [guide.closest('.rb-rl').classList.contains('hidden'), guide.value, guide.placeholder,
      Math.round(guide.getBoundingClientRect().height) <= 34, guide.getAttribute('aria-label')],
      [false, '', 'Optional guidance for the reviewer, e.g. focus on the migration', true, 'Guidance for the reviewer, optional']);
    const oneLine = guide.getBoundingClientRect().height;
    guide.value = 'Focus on the migration; skip the generated code.\nThe ledger table is new.';
    input(guide);
    check('r14 it grows with what it says', guide.getBoundingClientRect().height > oneLine + 10, true);
    gd.querySelector(`.rb-found[data-url="${WEB91}"] input`).click();
    const st0 = STARTED.length;
    gd.querySelector('.ok').click();
    await until(() => STARTED.length > st0 && q('.modal.rb-paste').dataset.state === 'done');
    key(q('.modal.rb-paste'), 'Escape');
    check('r14 Add & start review starts the ticked pull requests\' review with the guidance', STARTED.slice(st0).map(r => [r.key, r.urls, r.guidance]),
      [['NEW-20', [API90], 'Focus on the migration; skip the generated code.\nThe ledger table is new.']]);
    menuOf('NEW-20').find(i => i.label === 'Remove from Review board').action();
    // a read that fails, then Try again
    SLACK.read = [502, { error: 'the message could not be read: not_in_channel' }];
    q('[data-rb="add"]').click();
    const fd = q('.modal.rb-paste');
    fd.querySelector('.rb-paste-text').value = SLINK;
    input(fd.querySelector('.rb-paste-text'));
    await until(() => fd.dataset.read === 'failed');
    check('r14 a read that fails says why, with Try again', [words(fd.querySelector('.rb-paste-read .wm-hint')), words(fd.querySelector('[data-pa="retry"]'))],
      ['Cannot read the message: the message could not be read: not_in_channel', 'Try again']);
    SLACK.read = [200, { link: SLINK, channel: 'C0123ABCD', ts: '1700000000.123456', react: false, prs: [], text: `[NEW-21]: Again\n• ${API90}` }];
    const slackReads1 = slackReads();
    fd.querySelector('[data-pa="retry"]').click();
    await until(() => fd.dataset.read === 'read');
    check('r14 Try again reads it again and lists its pull requests', [slackReads() - slackReads1, foundRows().map(r => r[0])], [1, ['api#90 Migrate the ledger']]);
    fd.querySelector('.cancel').click();
    // a read that answers under 300ms never shows the skeleton: the list comes straight
    const skels = [];
    const mo = new MutationObserver(() => { if (document.querySelector('.modal.rb-paste .pa-sks')) skels.push(1); });
    mo.observe(document.body, { subtree: true, childList: true });
    paste(q('.rb-lanes'), `[NEW-22]: Quick\n${API90}`);
    await until(() => !!q('.modal.rb-paste') && q('.modal.rb-paste').dataset.read === 'read');
    mo.disconnect();
    check('r14 a read under 300ms shows no skeleton: the list comes straight', [skels.length, foundRows().map(r => r[0])], [0, ['api#90 Migrate the ledger']]);
    q('.modal.rb-paste .cancel').click();
    await until(() => !q('.modal.rb-paste'));

    // ---- moving a card: dragged onto a lane, or Move to
    const W7 = 'https://github.com/acme/worker/pull/7';
    const laneOf = id => q(`.rb-lane[data-lane="${id}"]`);
    const dragEv = (type, el, dt) => { const ev = new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true }); el.dispatchEvent(ev); return ev; };
    let dt = new DataTransfer();
    const start = dragEv('dragstart', card(W7), dt);
    await sleep(20);
    const marks = () => u => ['drop-ok', 'drop-refused', 'drop-no', 'drop-over'].filter(k => laneOf(u).classList.contains(k));
    const m = marks();
    check('a dragged card marks each lane with what a drop there does; the Board\'s handler never sees it', [start.defaultPrevented, card(W7).classList.contains('dragged'),
      ['toreview', 'reviewing', 'rereview', 'waiting', 'approved', 'merged'].map(l => [l, m(l), laneOf(l).querySelector('.lane-head').dataset.drop || ''])], [false, true, [
      ['toreview', [], ''], ['reviewing', ['drop-ok'], 'Start review'], ['rereview', ['drop-ok'], 'Move here'], ['waiting', ['drop-ok'], 'Move here'],
      ['approved', ['drop-ok'], 'Move here'], ['merged', ['drop-refused'], 'Merges happen on GitHub']]]);
    const over = dragEv('dragover', laneOf('waiting').querySelector('.lane-body'), dt);
    check('over a lane it can land on, the lane says so', [over.defaultPrevented, m('waiting')], [true, ['drop-ok', 'drop-over']]);
    {
      // Z5-10: the words sit in the lane's head in its count's place, over no card
      const head = laneOf('waiting').querySelector('.lane-head'), after = getComputedStyle(head, '::after'), first = laneOf('waiting').querySelector('.rb-card');
      const hr = head.getBoundingClientRect(), fr = first ? first.getBoundingClientRect() : { top: Infinity, bottom: Infinity };
      check('Z5-10: a lane says what a drop does in its head, in its count\'s place, over no card',
        [after.content, after.position, getComputedStyle(head.querySelector('.lane-count')).display, !(hr.bottom > fr.top + 0.5 && hr.top < fr.bottom)], ['"Move here"', 'static', 'none', true]);
    }
    dragEv('drop', laneOf('waiting').querySelector('.lane-body'), dt);
    dragEv('dragend', document.body.contains(card(W7)) ? card(W7) : laneOf('waiting'), dt);
    await sleep(20);
    check('dropped on Waiting on author, it stays there by hand, marked moved, the store keeping it', [names().waiting, words(card(W7).querySelector('.rb-moved')),
      Object.keys(store.get('reviewboard.placed', {})), TOASTS.pop(), qa('.rb-lane.drop-ok').length],
    [['PROJ-123', 'worker#7'], 'moved', [W7], 'Moved worker#7 to Waiting on author, until a PR of it changes', 0]);
    dt = new DataTransfer();
    dragEv('dragstart', card(W7), dt);
    await sleep(20);
    dragEv('dragover', laneOf('merged'), dt);
    dragEv('drop', laneOf('merged'), dt);
    dragEv('dragend', card(W7), dt);
    check('Merged refuses it, saying why', [names().waiting.includes('worker#7'), TOASTS.pop()], [true, 'worker#7: Merged follows GitHub: a card goes there once its PRs merge']);
    dt = new DataTransfer();
    dragEv('dragstart', card(W7), dt);
    await sleep(20);
    dragEv('dragover', laneOf('reviewing'), dt);
    dragEv('drop', laneOf('reviewing'), dt);
    dragEv('dragend', card(W7), dt);
    check('dropped on Reviewing, it starts its review', REVIEW_DIALOGS.pop(), { key: 'nt-bump-the-queue-client', urls: [W7] });
    items = menuOf(W7);
    const move = items.find(i => i.label === 'Move to');
    check('its menu: Move to the lanes it can go to, Return to the lane GitHub puts it in', [move.items.map(i => i.label), labels(items).filter(l => /^Return to/.test(l))],
      [['To review', 'Reviewing: Start Review…', 'Re-review', 'Approved'], ['Return to To review']]);
    move.items.find(i => i.label === 'Approved').action();
    check('Move to Approved moves it there', [names().approved, TOASTS.pop()], [['worker#7'], 'Moved worker#7 to Approved, until a PR of it changes']);
    menuOf(W7).find(i => i.label === 'Return to To review').action();
    check('Return to puts it back, no longer moved', [names().toreview.includes('worker#7'), card(W7).querySelector('.rb-moved'), store.get('reviewboard.placed'), TOASTS.pop()],
      [true, null, {}, 'worker#7 is back in To review']);

    // ---- Clean up: the review and PR spaces whose PRs you all approved or that merged
    const P190 = '/home/you/code/spaces/pr-190', P30 = '/home/you/code/spaces/pr-web-30';
    const cleanBtn = () => q('[data-rb="cleanup"]');
    check('Clean up counts the spaces whose PRs are all done: the closed api#190\'s, not ABC-14\'s still in review', [words(cleanBtn()), cleanBtn().disabled], ['Clean up1', false]);
    MARKS.push({ kind: 'pr', url: 'https://github.com/acme/web/pull/30', path: P30 });
    CB.emit('askspaces');
    await until(() => words(cleanBtn()) === 'Clean up2');
    CLEANUP.preview[P190] = { ok: true, sessions: ['pr-190-sh'], trees: ['api'], belongings: [{ kind: 'terminals', what: '1 terminal', names: ['pr-190-sh'], goes: true },
      { kind: 'review', what: 'a review of 1 comment (1 draft)', goes: true }] };
    CLEANUP.preview[P30] = { ok: false, forceable: true, reason: 'web has uncommitted changes: Force removes them too', sessions: [], trees: ['web'], belongings: [] };
    cleanBtn().click();
    await until(() => !!q('.rb-clean') && qa('.rb-clean .cu-row[data-state="checking"]').length === 0);
    const rowsNow = () => qa('.rb-clean .cu-row').map(r => [words(r.querySelector('.cu-key')), words(r.querySelector('.cu-lane')), r.dataset.state, r.querySelector('.cu-pick').checked,
      r.querySelector('.cu-plan').textContent.trim()]);
    check('the dialog previews each space: what goes, or why not, a blocked one unchecked', [rowsNow(), words(q('.rb-clean .btn.ok')), POSTS.filter(x => x.path === '/api/askspaces/cleanup').map(x => x.body)], [[
      ['pr-190', 'closed', 'ready', true, 'kills pr-190-sh\nremoves the worktree api and the folder\nends a review of 1 comment (1 draft)'],
      ['pr-web-30', 'merged', 'blocked', false, 'web has uncommitted changes: Force removes them too']],
    'Clean up 1', [{ paths: [P190, P30], dryRun: true }]]);
    {
      const fold = q('.rb-clean details.wm-disc');
      check('Z5-15: the review Clean up says what goes in one line over the rows, the rest in a closed What goes fold, an icon a line',
        [words(q('.rb-clean .cu-what')), Math.round(q('.rb-clean .cu-what').getBoundingClientRect().height) <= 20, !!fold && !fold.open, fold ? qa('.rb-clean .cu-goes li svg').length : 0],
        ['Removes each review space\'s worktrees and folder; nothing is forced.', true, true, 6]);
    }
    const forceOf = i => qa('.rb-clean .cu-row')[i].querySelector('.cu-force');
    const picks = () => qa('.rb-clean .cu-pick').map(b => [b.checked, b.disabled]);
    check('only the blocked row Force would clean up offers Force; the other keeps it, off, saying why (w127e)', qa('.rb-clean .cu-force').map(f => [f.classList.contains('off'), f.querySelector('.cu-forced').disabled, f.title]),
      [[true, true, 'Nothing a force would change'], [false, false, 'Removes the worktrees even with changes left in them']]);
    forceOf(1).querySelector('span').click();
    check('ticking its Force checks the row, to clean up', [forceOf(1).querySelector('.cu-forced').checked, picks(), words(q('.rb-clean .btn.ok'))], [true, [[true, false], [true, false]], 'Clean up 2']);
    forceOf(1).querySelector('.cu-forced').click();
    check('unticking it unchecks the row again', [picks(), words(q('.rb-clean .btn.ok'))], [[[true, false], [false, true]], 'Clean up 1']);
    forceOf(1).querySelector('.cu-forced').click();
    CLEANUP.run[P190] = { ok: true, killed: ['pr-190-sh'], trees: ['api'], belongings: [{ kind: 'terminals', what: '1 terminal', names: ['pr-190-sh'], goes: true },
      { kind: 'review', what: 'a review of 1 comment (1 draft)', goes: true }] };
    MARKS.splice(MARKS.findIndex(m => m.path === P190), 1);
    CLEANUP.run[P30] = { ok: false, reason: 'cannot remove the worktree ~/code/spaces/pr-web-30/web: busy', killed: [], trees: ['web'], belongings: [] };
    q('.rb-clean .btn.ok').click();
    const okNow = q('.rb-clean .btn.ok');
    check('w127e: while it runs, Clean up keeps its place, off, its state as its label', [words(okNow), okNow.disabled, okNow.title], ['Cleaning up…', true, 'The clean up is running: each row says how it goes']);
    await until(() => qa('.rb-clean .cu-row[data-state="cleaned"]').length === 1 && qa('.rb-clean .cu-row[data-state="failed"]').length === 1 && words(cleanBtn()) === 'Clean up1');
    check('Clean up runs the checked ones, forcing the Force one, closes their tabs, toasts and reads the spaces again', [rowsNow().map(r => r.slice(2)),
      POSTS.filter(x => x.path === '/api/askspaces/cleanup').pop().body, CLOSED, TOASTS.pop(), words(q('.rb-clean .btn.cancel')), qa('.rb-clean .cu-forced').map(f => f.disabled)],
    [[['cleaned', true, 'Cleaned up; killed pr-190-sh; ended a review of 1 comment (1 draft)'], ['failed', true, 'cannot remove the worktree ~/code/spaces/pr-web-30/web: busy']],
      { paths: [P190, P30], force: [P30] }, [P190], 'Cleaned up pr-190; pr-web-30 not: cannot remove the worktree ~/code/spaces/pr-web-30/web: busy', 'Close', [true, true]]);
    check('w127e: once it ran, Clean up stays, off, reading Cleaned up', [words(q('.rb-clean .btn.ok')), q('.rb-clean .btn.ok').disabled, q('.rb-clean .btn.ok').title], ['Cleaned up', true, 'The clean up ran: each row says how it went']);
    q('.rb-clean .btn.ok').click();
    await sleep(100);
    check('w127e: a click on it runs nothing again', POSTS.filter(x => x.path === '/api/askspaces/cleanup' && !x.body.dryRun).length, 1);
    q('.rb-clean .btn.cancel').click();
    check('Close shuts the dialog', !!q('.rb-clean'), false);
    {
      // w127e: a dry run that gave no answer for a row: its Force keeps its place, off, saying why
      const real = window.fetch;
      window.fetch = async (url, opts = {}) => (String(url) === '/api/askspaces/cleanup' && JSON.parse(opts.body || '{}').dryRun
        ? new Response('', { status: 200, headers: { 'Content-Type': 'application/x-ndjson' } }) : real(url, opts));
      cleanBtn().click();
      await until(() => !!q('.rb-clean') && qa('.rb-clean .cu-row[data-state="checking"]').length === 0);
      check('w127e: a row the dry run gave no answer for: unchecked, its Force off, saying why', qa('.rb-clean .cu-row').map(r => [r.querySelector('.cu-pick').checked, r.querySelector('.cu-forced').disabled, r.querySelector('.cu-force').title]),
        [[false, true, 'Not checked: nothing a force would change is known']]);
      window.fetch = real;
      q('.rb-clean .btn.cancel').click();
      await until(() => !q('.rb-clean'));
    }

    CB.dash.setBoardMode('implementation');
    check('Implementation hides the review board', q('#dashReviewBoard').classList.contains('hidden'), true);

    // ---- away from the review board (D24): its dialogs open over whatever shows and leave it there
    const away = () => [CB.dash.boardMode(), window.DASH_SHOWN || 0];
    TOASTS.length = 0;
    TOAST_ACTS.length = 0;
    CB.reviewBoard.addPRs('[NEW-8]: Away\nhttps://github.com/acme/web/pull/41');
    check('Add PRs opens away from the review board, which stays hidden: no view switches', [!!q('.modal.rb-paste'), q('#modalBack').classList.contains('hidden'), away()], [true, false, ['implementation', 0]]);
    await until(() => q('.modal.rb-paste').dataset.read === 'read');
    q('.modal.rb-paste .add').click();
    await until(() => q('.modal.rb-paste').dataset.state === 'done');
    check('Add keeps its card and stays where it was; ended, the dialog says so, offering Show on Board as the board is out of view, no toast',
      [store.get('reviews.pasted').some(g => g.key === 'NEW-8'), words(q('.modal.rb-paste .jb-t')), qa('.modal.rb-paste .row-btns .btn').map(words), TOASTS, away()],
      [true, 'Added 1 PR to the review board', ['Show on Board', 'Done'], [], ['implementation', 0]]);
    key(q('.modal.rb-paste'), 'Escape');
    check('Esc is Done: it leaves you where you were', [!!q('.modal.rb-paste'), away()], [false, ['implementation', 0]]);
    CB.reviewBoard.addFromSlack();
    check('Add Slack PRs opens away from it too', [!!q('.modal.rb-paste'), away()], [true, ['implementation', 0]]);
    q('.modal.rb-paste .cancel').click();
    await CB.reviewBoard.cleanup();
    check('Clean up Review Workspaces opens away from it, its candidates read without the board shown', [!!q('.modal.rb-clean'), qa('.rb-clean .cu-row').length > 0, away()], [true, true, ['implementation', 0]]);
    q('.rb-clean .btn.cancel').click();
    const fresh = FRESH;
    CB.reviewBoard.refresh({ say: true });
    check('Refresh from elsewhere fetches again where you are, its toast offering Show on Board', [FRESH - fresh, TOASTS.pop(), TOAST_ACTS.map(a => a.label), away()], [1, 'Reading the pull requests to review from GitHub again', ['Show on Board'], ['implementation', 0]]);
    TOAST_ACTS.pop().run();
    check('Show on Board goes to the review board', [CB.dash.boardMode(), window.DASH_SHOWN], ['review', 1]);

    // ---- teams unknown is no banner: a quiet line with the filters, whose Set up… opens Settings
    q('.rb-opt[data-rb="card"][data-v="parent"]').click(); // w133a: picked while Jira is read
    Object.assign(LIST, { jira: false, myTeam: null, prs: LIST.prs.map(p => ({ ...p, team: { id: '', name: '' }, teamBy: '' })) });
    await sleep(200); // the refresh from elsewhere lands first
    const reads = READS, asked = [];
    CB.settings = { open: section => asked.push(section) };
    q('[data-rb="refresh"]').click();
    await until(() => READS > reads && !q('.rb-teamsnote').classList.contains('hidden'));
    {
      // w133a: without Jira, Card Parent stays picked and goes off: it reads as Rows Epic off does (no
      // fill, no ring, its text, dimmed); a live pick (CI All) keeps its look, LIVE as the base computes
      // it. Read with the app's look.css on (its one selected state), as the app loads it after this page's
      const LIVE = ['rgb(255, 255, 255)', 'color(srgb 1 1 1 / 0.06)', 'color(srgb 1 1 1 / 0.17) 0px 0px 0px 1px inset', '1'];
      const sheet = document.createElement('link');
      sheet.rel = 'stylesheet';
      sheet.href = '../../web/look.css';
      await new Promise((ok, bad) => { sheet.onload = ok; sheet.onerror = bad; document.head.append(sheet); });
      const look = b => { const c = getComputedStyle(b); return [c.color, c.backgroundColor, c.boxShadow, c.opacity]; };
      const opt = (rb, v) => q(`.rb-opt[data-rb="${rb}"][data-v="${v}"]`), parent = opt('card', 'parent'), epicOff = opt('rows', 'epic'), all = opt('ci', 'all');
      check('w133a: without Jira, Card Parent picked and off reads as Rows Epic off; CI All picked and live keeps its look',
        [parent.getAttribute('aria-pressed'), parent.disabled, epicOff.disabled, look(parent), all.getAttribute('aria-pressed'), all.disabled, look(all)],
        ['true', true, true, look(epicOff), 'true', false, LIVE]);
      sheet.remove();
      const fb = q('.rb-fbtn'), parentLabel = [fb.textContent, fb.title.split('\n\n').slice(1).join('\n\n'), !!q('.rb-row')];
      opt('card', 'ticket').click();
      // w133n: Rows Epic picked while Jira is read, then Jira unread: off, the board in its lanes alone
      Object.assign(LIST, { jira: true });
      let r0 = READS;
      q('[data-rb="refresh"]').click();
      await until(() => READS > r0 && !opt('rows', 'epic').disabled);
      opt('rows', 'epic').click();
      await until(() => !!q('.rb-row'));
      const withJira = [fb.textContent, qa('.rb-row').length > 0];
      Object.assign(LIST, { jira: false });
      r0 = READS;
      q('[data-rb="refresh"]').click();
      await until(() => READS > r0 && opt('rows', 'epic').disabled);
      const epicLabel = [fb.textContent, fb.title.split('\n\n').slice(1).join('\n\n'), !!q('.rb-row')];
      check('w133n: without Jira, the Filters button says only what is in effect: Card Parent and Rows Epic off say so in its tooltip, and the board lays out as their defaults do',
        [parentLabel, withJira, epicLabel],
        [['Filters', 'Card: Parent is off until Jira is read', false], ['Filters: rows by epic', true], ['Filters', 'Rows: Epic is off until Jira is read', false]]);
      opt('rows', 'none').click();
    }
    check('teams unknown shows with the filters, not as a banner', [words(q('.rb-teamsnote')), qa('.rb-note').filter(n => /Teams/.test(n.textContent)).length, !!q('.rb-fpop .rb-teamsnote')], ['Teams unknown·Set up…', 0, true]);
    q('.rb-teamsnote [data-rb="setup"]').click();
    check('Set up… opens Settings at Connections', asked, ['connections']);
    {
    // Z5-05: a PR is two lines that stay together: its ref and size on the first, its checks, reviews
    // and state on the second from the ref's left edge, neither wrapping; PRs sit further apart than
    // a PR's own lines
    const box = el => el.getBoundingClientRect();
    const prRows = qa('.rb-card .rb-pr').filter(r => r.getClientRects().length);
    const lines = prRows.map(r => { const top = r.querySelector('.rb-pr-top'), state = r.querySelector('.rb-pr-state'), ref = r.querySelector('.rb-ref');
      if (!top || !state) return 'no two lines';
      const kids = el => [...el.children].filter(k => k.getClientRects().length), oneLine = el => kids(el).every(k => Math.abs(box(k).top + box(k).height / 2 - (box(el).top + box(el).height / 2)) <= 2);
      return [oneLine(top), !kids(state).length || oneLine(state), !kids(state).length || Math.abs(box(kids(state)[0]).left - box(ref).left) <= 1, box(state).top >= box(top).bottom - 0.5].every(Boolean) || [oneLine(top), oneLine(state)]; });
    const between = prRows.slice(1).map((r, i) => [r, prRows[i]]).filter(([r, p]) => r.parentElement === p.parentElement).map(([r, p]) => box(r).top - box(p).bottom);
    check('Z5-05: every PR row is two lines, each on one line, the state under the ref from its left edge; PRs further apart than their lines',
      [prRows.length > 3, lines.filter(x => x !== true), between.length > 0 && Math.min(...between) > 2], [true, [], true]);
    // Z5-06: with the keyboard on a card its buttons stand beside the key and age, never over them
    const covered = qa('.rb-card').filter(c => c.querySelector('.rb-act') && c.querySelector('.rb-age')).map(c => {
      c.focus({ preventScroll: true });
      const age = box(c.querySelector('.rb-age')), acts = [...c.querySelectorAll('.rb-act')].map(box);
      return acts.some(b => b.left < age.right && b.right > age.left && b.top < age.bottom && b.bottom > age.top) ? c.dataset.id : null;
    }).filter(Boolean);
    check('Z5-06: a card\'s Open review workspace and Run reviewer cover none of its key and age', covered, []);
    // w128p: Z5-06 held only on the days whose names are narrow: PROJ-200 merged on a Wednesday, the
    // widest, so it cannot pass by the calendar; a key gives way (an ellipsis, its tooltip whole), the
    // age stays whole, both inside the card's key and age, beside its buttons
    {
      const c = card('PROJ-200'), id = c.querySelector('.bc-id'), key = c.querySelector('.bc-key'), age = c.querySelector('.rb-age'), first = box(c.querySelector('.bc-marks'));
      c.focus({ preventScroll: true });
      check('w128p: PROJ-200 merged on a Wednesday, the widest day name', /^merged Wed \d\d:\d\d$/.test(words(age)), true);
      check('w128p: on the narrow merged card its key and age lie inside their box, before its buttons; the age whole, the key\'s tooltip whole',
        [box(key).right <= box(id).right + 0.5, box(age).right <= box(id).right + 0.5, box(id).right <= first.left + 0.5, age.scrollWidth <= age.clientWidth, key.title],
        [true, true, true, true, 'PROJ-200: Cache the totals']);
    }
    // Z5-08: a PR's ref takes a 24px click, and the merged mark and a red age read at 4.5:1
    const parse = c => {
      const srgb = String(c).match(/color\(srgb ([^)]+)\)/);
      if (srgb) { const p = srgb[1].split(/[\s/]+/).filter(Boolean).map(Number); return { r: p[0] * 255, g: p[1] * 255, b: p[2] * 255, a: p.length > 3 ? p[3] : 1 }; }
      const m = String(c).match(/rgba?\(([^)]+)\)/); if (!m) return null; const p = m[1].split(/[\s,/]+/).filter(Boolean).map(Number); return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
    };
    const over = (t, b) => ({ r: t.r * t.a + b.r * (1 - t.a), g: t.g * t.a + b.g * (1 - t.a), b: t.b * t.a + b.b * (1 - t.a), a: 1 });
    const lum = c => [c.r, c.g, c.b].map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }).reduce((t, v, i) => t + v * [0.2126, 0.7152, 0.0722][i], 0);
    const contrastOf = el => {
      const stack = [];
      for (let n = el; n && n.nodeType === 1; n = n.parentElement) { const c = parse(getComputedStyle(n).backgroundColor); if (c && c.a > 0) { stack.push(c); if (c.a >= 1) break; } }
      let bg = parse(getComputedStyle(document.body).backgroundColor) || { r: 33, g: 33, b: 33, a: 1 };
      for (const c of stack.reverse()) bg = over(c, bg);
      const fg = over(parse(getComputedStyle(el).color), bg), [l1, l2] = [lum(fg), lum(bg)].sort((a, b) => b - a);
      return +((l1 + 0.05) / (l2 + 0.05)).toFixed(2);
    };
    const age = q('.rb-card .rb-age'), tone = age.dataset.tone;
    age.dataset.tone = 'bad';
    const reads = [...qa('.rb-gonemark').filter(m => m.getClientRects().length), age].map(contrastOf);
    if (tone == null) delete age.dataset.tone; else age.dataset.tone = tone;
    check('Z5-08: every PR ref is 24px tall to click; "merged" and a red age read at 4.5:1 or more',
      [qa('.rb-card a.rb-ref').filter(a => a.getClientRects().length && box(a).height < 23.5).length, reads.length > 1 && reads.every(r => r >= 4.5) || reads], [0, true]);
    }

    // ---- MO-flows-6: in Add PRs…, what it read and Run the reviewer come in and go by their height,
    // the rows under them and the buttons sliding: in the DOM at once, their height easing from 0 (or
    // to 0, as a ghost) over --motion-size and fading over --motion-fast; nothing else moves at once;
    // under reduced motion nothing moves
    const REDUCE = [];
    const motionOn = on => {
      if (!on) { CB.motion.reduced(null); for (const [sheet, i, text] of REDUCE.reverse()) sheet.insertRule(text, i); REDUCE.length = 0; return; }
      CB.motion.reduced(false);
      for (const sheet of document.styleSheets) for (let i = sheet.cssRules.length - 1; i >= 0; i--) {
        const r = sheet.cssRules[i];
        if (r.media && /prefers-reduced-motion:\s*reduce/.test(r.media.mediaText)) { REDUCE.push([sheet, i, r.cssText]); sheet.deleteRule(i); }
      }
    };
    const settle = async () => { for (const a of document.getAnimations()) if (a.effect.getTiming().iterations !== Infinity) a.finish(); await sleep(40); };
    const times = el => (el ? el.getAnimations().map(a => Math.round(a.effect.getTiming().duration)).sort((x, y) => x - y) : 'not on the page');
    const grows = el => (el ? el.getAnimations().map(a => a.effect.getKeyframes()[0].height).filter(Boolean) : 'not on the page');
    const shuts = el => (el ? el.getAnimations().map(a => a.effect.getKeyframes()[1].height).filter(Boolean) : 'not on the page');
    const top = sel => q(sel).getBoundingClientRect().top;
    // still says a box moved no more than half a pixel since at
    const still = (sel, at) => Math.abs(top(sel) - at) <= 0.5;
    const typeIn = (d, text) => { const t = d.querySelector('textarea'); t.value = text; t.dispatchEvent(new Event('input', { bubbles: true })); };
    motionOn(true);
    // the board: a read that drops a PR takes its card out as a ghost in its lane, the cards under it
    // sliding up on translate, and one that brings it back fades it in; under reduced motion the same
    // reads move nothing
    CB.dash.setBoardMode('review');
    await until(() => qa('.rb-card').length > 0);
    await settle();
    // a card of one PR no review space holds and no other read brings back, with cards under it
    const prOf = c => LIST.prs.find(p => c.querySelector(`a[href="${p.url}"]`));
    // (an add's link row for a PR GitHub has none at brings it back too)
    const held = new Set([...MARKS.flatMap(mk => (mk.prs || []).map(p => p.url)), ...EXTRA.map(p => p && p.url), ...ADDSRV.adds.flatMap(a => a.cards.flatMap(c => c.prs.map(p => p.url)))]);
    const lone = c => c.querySelectorAll('.rb-pr').length === 1 && prOf(c) && !held.has(prOf(c).url);
    const lane = qa('.rb-lane').find(l => [...l.querySelectorAll('.rb-card')].slice(0, -1).some(lone)), cards = [...lane.querySelectorAll('.rb-card')];
    const gone = cards.slice(0, -1).find(lone), goneId = gone.dataset.id, under = cards.slice(cards.indexOf(gone) + 1).map(c => c.dataset.id);
    const dropped = prOf(gone), listWas = LIST.prs;
    const reads0 = READS;
    LIST.prs = LIST.prs.filter(p => p !== dropped);
    CB.reviewBoard.refresh();
    await upon(() => READS > reads0 && !q(`.rb-card[data-id="${goneId}"]:not(.mo-ghost)`));
    const ghostCard = q(`.rb-card.mo-ghost[data-id="${goneId}"]`), slid = under.map(id => q(`.rb-card[data-id="${id}"]:not(.mo-ghost)`)).filter(Boolean);
    check('MO-flows-6: a read without a PR: its card is gone at once and leaves as a ghost in its lane no one can click, fading over --motion-fast; the cards under it slide up on translate over --motion-size',
      [!!dropped, !!ghostCard && ghostCard.closest('.rb-lane') === lane, !!ghostCard && ghostCard.inert, times(ghostCard), slid.length > 0 && slid.every(c => times(c).join() === '170' && 'translate' in c.getAnimations()[0].effect.getKeyframes()[0])],
      [true, true, true, [120], true]);
    check('MO-flows-6: the lanes are the nodes they were: a read redraws into them', [lane.isConnected, q(`.rb-lane[data-lane="${lane.dataset.lane}"]`) === lane], [true, true]);
    await settle();
    LIST.prs = listWas;
    const reads1 = READS;
    CB.reviewBoard.refresh();
    await upon(() => READS > reads1 && !!q(`.rb-card[data-id="${goneId}"]`));
    const back = q(`.rb-card[data-id="${goneId}"]`);
    check('MO-flows-6: and a read with it again: its card comes in, there at once and fading in over --motion-fast', times(back), [120]);
    await settle();
    motionOn(false);
    LIST.prs = LIST.prs.filter(p => p !== dropped);
    const reads2 = READS;
    CB.reviewBoard.refresh();
    await upon(() => READS > reads2 && !q(`.rb-card[data-id="${goneId}"]`));
    check('MO-flows-6: under reduced motion a read moves no card and leaves no ghost', [q('.rb-lanes').getAnimations({ subtree: true }).filter(a => a.effect && a.effect.getTiming().iterations !== Infinity).length, qa('.rb-card.mo-ghost').length], [0, 0]);
    LIST.prs = listWas;
    const reads3 = READS;
    CB.reviewBoard.refresh();
    await until(() => READS > reads3 && !!q(`.rb-card[data-id="${goneId}"]`));
    motionOn(true);
    CB.reviewBoard.addPRs();
    const md = q('.modal.rb-paste');
    check('MO-flows-6: the dialog\'s first paint moves nothing in it', md.querySelector('.form').getAnimations({ subtree: true }).length, 0);
    // the buttons' place under what the dialog reads, wherever the dialog itself sits (modal.js)
    const ftGap = () => Math.round(md.querySelector('.wm-ft').getBoundingClientRect().top - md.querySelector('.rb-io').getBoundingClientRect().bottom);
    await settle();
    const ftGapAt = ftGap();
    let okAt = top('.modal.rb-paste .ok');
    const okBefore = okAt;
    EXTRA_HELD = [];
    typeIn(md, 'Review please\nhttps://github.com/acme/lib/pull/5');
    const runL = md.querySelector('.rb-run-l'), hintGhost = md.querySelector('.rb-paste-read .mo-ghost'), room = md.querySelector('[data-k="found"]');
    const typed = [times(runL), grows(runL), !!hintGhost && hintGhost.dataset.k, shuts(hintGhost), times(room), grows(room), room && room.dataset.wait, still('.modal.rb-paste .ok', okAt)];
    await until(() => EXTRA_HELD.length === 1);
    await settle();
    okAt = top('.modal.rb-paste .ok');
    EXTRA_HELD.shift()();
    EXTRA_HELD = null;
    await upon(() => md.dataset.read === 'read');
    const found = md.querySelector('[data-k="found"]');
    check('MO-flows-6: a message typed: Run the reviewer and the room of what it reads come in by their height and the hint goes by its height as a ghost at once; once read, the rows land in that room, nothing moving; the buttons not moved yet',
      [...typed, qa('.modal.rb-paste .rb-found:not(.mo-ghost *) b').map(words), times(found), md.getAnimations().length, still('.modal.rb-paste .ok', okAt)],
      [[120, 170], ['0px'], 'hint', ['0px'], [120, 170], ['0px'], 'all', true, ['lib#5'], [], 0, true]);
    // the dialog sees the change (modal.js, a microtask) with its content at its first frame: it
    // leaves the content's ease to carry it, and has no ease of its own
    await null;
    check('MO-flows-6: the dialog follows its content\'s ease, with no ease of its own on top', md.getAnimations().filter(a => a.effect.getKeyframes().some(k => k.height != null)).length, 0);
    // then frame by frame as it plays out (the hint's ghost going, the reads landing; the run's clock
    // stands still, so each frame steps what runs by 16ms and lets a frame be drawn): any ease of the
    // dialog's height starts at the height last drawn, so it never steps back to an older one
    const jumps = [], eased = new Set();
    let drawnH = md.getBoundingClientRect().height;
    for (let f = 0; f < 30; f++) {
      for (const a of document.getAnimations()) if (a.effect.getTiming().iterations !== Infinity && a.playState === 'running') a.currentTime = (a.currentTime || 0) + 16;
      await new Promise(r => requestAnimationFrame(r));
      for (const a of md.getAnimations()) {
        const from = parseFloat(a.effect.getKeyframes()[0].height);
        if (eased.has(a) || Number.isNaN(from)) continue;
        eased.add(a);
        if (Math.abs(from - drawnH) > 24) jumps.push([Math.round(from), Math.round(drawnH)]);
      }
      drawnH = md.getBoundingClientRect().height;
    }
    check('MO-flows-6: as it plays out, every ease of the dialog starts at the height last drawn', jumps, []);
    await settle();
    await sleep(300);
    await settle();
    check('MO-flows-6: once it ends, no ghost is left and the buttons are where the found list and Run the reviewer put them as it was typed',
      [qa('.modal.rb-paste .mo-ghost').length, top('.modal.rb-paste .ok') !== okBefore, still('.modal.rb-paste .ok', okAt), ftGap() - ftGapAt], [0, true, true, 0]);
    okAt = top('.modal.rb-paste .ok');
    typeIn(md, 'Review please\nhttps://github.com/acme/lib/pull/5\nhttps://github.com/acme/web/pull/12');
    const r12 = md.querySelector('.rb-found[data-url="https://github.com/acme/web/pull/12"]'), r11 = md.querySelector('.rb-found[data-url="https://github.com/acme/lib/pull/5"]');
    check('MO-flows-6: a pull request more: its row comes in by its height; the row already there and the list move not',
      [times(r12.closest('.rb-fw')), grows(r12.closest('.rb-fw')), times(r11.closest('.rb-fw')), md.querySelector('[data-k="found"]').getAnimations().length, still('.modal.rb-paste .ok', okAt)], [[120, 170], ['0px'], [], 0, true]);
    await settle();
    okAt = top('.modal.rb-paste .ok');
    typeIn(md, SLINK);
    await settle();
    okAt = top('.modal.rb-paste .ok');
    SLACK.read = [502, { error: 'the message could not be read: not_in_channel' }];
    const reading = md.querySelector('[data-k="reading"]');
    check('MO-flows-6: a Slack link typed: its reading section is there at once, holding its room through the quiet start; Add waits for no read (add-bg)',
      [!!reading, reading ? words(reading.querySelector('.wm-lbl')) : 'none', reading && reading.dataset.wait, md.querySelector('.add').disabled], [true, 'Reading the thread…', 'all', false]);
    await settle();
    await upon(() => !!md.querySelector('[data-k="failed"]'));
    const failedLine = md.querySelector('[data-k="failed"]');
    okAt = top('.modal.rb-paste .ok');
    check('MO-flows-6: the read failed: its line is there at once and comes in by its height, so the buttons slide; they have not moved yet',
      [words(failedLine.querySelector('.wm-hint')), words(failedLine.querySelector('[data-pa="retry"]')), times(failedLine), grows(failedLine), still('.modal.rb-paste .ok', okAt)], ['Cannot read the message: the message could not be read: not_in_channel', 'Try again', [120, 170], ['0px'], true]);
    await settle();
    motionOn(false);
    typeIn(md, 'Review please\nhttps://github.com/acme/lib/pull/5');
    check('MO-flows-6: under reduced motion the lines change with nothing moving and no ghost',
      [md.querySelector('.form').getAnimations({ subtree: true }).length, qa('.modal.rb-paste .mo-ghost').length, !!md.querySelector('[data-k="found"]')], [0, 0, true]);
    md.querySelector('.cancel').click();
    await until(() => !q('.modal.rb-paste'));

    // ---- r19: Add PRs reading one pull request grows once, by one ease, and its answer lands in the
    // room kept for it: frame by frame (the run's clock stands still, so each frame steps what runs by
    // 16ms) from the link typed, through the quiet start and the skeleton, to GitHub's answer
    motionOn(true);
    CB.reviewBoard.addPRs();
    const gd2 = q('.modal.rb-paste');
    await settle();
    const h0 = gd2.getBoundingClientRect().height, heights = [];
    // the run's clock in the case's hands: an animation made from here starts at a rate of 0 (still
    // running, as modal.js asks of a content ease) and each frame moves it on 16ms, wall time none
    const make = Element.prototype.animate, kept = new Set();
    Element.prototype.animate = function (...args) { const a = make.apply(this, args); a.playbackRate = 0; kept.add(a); return a; };
    const release = () => { Element.prototype.animate = make; for (const a of kept) a.playbackRate = 1; kept.clear(); };
    const frame = async () => {
      for (const a of document.getAnimations()) {
        if (a.effect.getTiming().iterations === Infinity) continue;
        const t = (a.currentTime || 0) + 16;
        if (kept.has(a) && t >= a.effect.getComputedTiming().endTime) { kept.delete(a); a.playbackRate = 1; a.finish(); } else if (kept.has(a) || a.playState === 'running') a.currentTime = t;
      }
      await new Promise(r => requestAnimationFrame(r));
      heights.push(Math.round(gd2.getBoundingClientRect().height * 10) / 10);
    };
    EXTRA_HELD = [];
    typeIn(gd2, 'https://github.com/acme/lib/pull/5');
    while (!(EXTRA_HELD.length === 1 && gd2.querySelector('[data-k="found"]:not([data-wait]) .rb-wait')) && heights.length < 400) await frame();
    const skelAt = heights.length, skelWords = words(gd2.querySelector('[data-k="found"] .wm-lbl'));
    EXTRA_HELD.shift()();
    EXTRA_HELD = null;
    while (gd2.dataset.read !== 'read' && heights.length < 800) await frame();
    for (let i = 0; i < 20; i++) await frame();
    release();
    const moves = heights.map((v, i) => Math.round((v - (i ? heights[i - 1] : h0)) * 10) / 10);
    const moving = moves.map((d, i) => (Math.abs(d) >= 0.5 ? i : -1)).filter(i => i >= 0);
    const eases = moving.filter((i, n) => !n || moving[n - 1] !== i - 1).length;
    window.R19_FRAMES = { frames: heights.length, skeletonAt: skelAt, moving: moving.length, from: Math.round(h0), to: Math.round(heights.at(-1)), path: heights.filter((v, i) => !i || v !== heights[i - 1]) };
    check('r19 reading one PR the dialog grows once, smoothly and never back: one ease from the link typed, its height kept through the skeleton and the answer',
      { eases, back: moves.filter(d => d <= -0.5).length, grew: heights.at(-1) > h0 + 40, sinceSkeleton: heights.slice(skelAt - 1).filter((v, i, all) => i && v !== all[i - 1]).length, skelWords, rows: foundRows() },
      { eases: 1, back: 0, grew: true, sinceSkeleton: 0, skelWords: 'Reading the pull requests…', rows: [['lib#5 Widget lib', 'carol · open · +1 −1 · No CI', true]] });
    check('r19 the ease is CB.motion\'s (--motion-size), not a jump: more than one frame', moving.length > 3, true);

    // ---- r20 ruling: a pull request GitHub has no row for lands at its skeleton row's height, its second
    // line saying so; the dialog never shrinks back
    await settle();
    EXTRA_HELD = [];
    typeIn(gd2, 'https://github.com/acme/lib/pull/777');
    await until(() => EXTRA_HELD.length === 1 && gd2.querySelector('[data-k="found"]:not([data-wait]) .rb-wait'));
    await settle();
    const rowH = () => Math.round(gd2.querySelector('.rb-fw:not(.mo-ghost)').getBoundingClientRect().height), skelRow = rowH(), skelDialog = Math.round(gd2.getBoundingClientRect().height);
    EXTRA_HELD.shift()();
    EXTRA_HELD = null;
    await until(() => gd2.dataset.read === 'read');
    await settle();
    check('r20 a pull request GitHub has no row for lands at its skeleton row\'s height, its second line saying it is added as a link, the dialog no shorter',
      [rowH() === skelRow, foundRows(), Math.round(gd2.getBoundingClientRect().height) >= skelDialog], [true, [['lib#777 The card takes its name', 'Not found on GitHub · added as a link', true]], true]);

    // ---- r19: while GitHub is asked about the pull requests both Add buttons wait, the footer saying
    // Reading…; once it failed they are on, the footer saying Add without details
    const fl = () => words(gd2.querySelector('.wm-fl')), btns = () => [gd2.querySelector('.add').disabled, gd2.querySelector('.ok').disabled, fl()];
    EXTRA_HELD = [];
    EXTRA_DOWN = 'GitHub did not answer';
    typeIn(gd2, 'https://github.com/acme/lib/pull/5\nhttps://github.com/acme/api/pull/90');
    const typedBtns = btns();
    await until(() => EXTRA_HELD.length === 1);
    const askedBtns = btns();
    EXTRA_HELD.shift()();
    EXTRA_HELD = null;
    await until(() => gd2.dataset.read === 'read');
    check('r19 a pull request more: both Add buttons stay on while it is read (add-bg); GitHub failing, they say Add without details, the rows as the message has them',
      [typedBtns, askedBtns, btns(), foundRows().map(r => r[0]), !!gd2.querySelector('[data-k="missed"]')],
      [[false, false, ''], [false, false, ''], [false, false, 'Add without details'], ['lib#5 Widget lib', 'api#90 The card takes its name'], true]);
    EXTRA_DOWN = '';
    gd2.querySelector('.cancel').click();
    await until(() => !q('.modal.rb-paste'));
    await settle();

    // ---- r19: nothing done in Add PRs reaches the board under it. Enter in the box or the guidance, a
    // click or a double-click on a read row and Esc stay in the dialog (it is the keys' owner, and it
    // is no part of the board); a double-click whose first click closes it (the scrim, ✕) has its
    // second click land on the board through the closing copy, which is inert: that click goes nowhere
    const flowWas = CB.reviewFlow, opened = [];
    CB.reviewFlow = { openRequest: c => opened.push(c.id) };
    const press = (el, n, at) => {
      const o = { bubbles: true, cancelable: true, composed: true, view: window, detail: n, clientX: at[0], clientY: at[1] };
      for (const type of ['mousedown', 'mouseup', 'click']) el.dispatchEvent(new MouseEvent(type, o));
      if (n === 2) el.dispatchEvent(new MouseEvent('dblclick', o));
    };
    const mid = el => { const r = el.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; };
    const opener = qa('.rb-card')[0];
    opener.focus();
    CB.reviewBoard.addPRs('https://github.com/acme/lib/pull/5');
    const kd = q('.modal.rb-paste');
    await until(() => kd.dataset.read === 'read');
    const kbox = kd.querySelector('.rb-paste-text');
    kbox.focus();
    key(kbox, 'Enter');
    key(kd.querySelector('.rb-guide'), 'Enter');
    const rowT = kd.querySelector('.rb-found .wm-t');
    press(rowT, 1, mid(rowT));
    press(rowT, 1, mid(rowT));
    press(rowT, 2, mid(rowT));
    const inside = [!!q('.modal.rb-paste'), opened.slice(), CB.dash.boardMode(), document.activeElement === opener];
    kbox.focus();
    key(kbox, 'Escape');
    check('r19 Enter in the box and the guidance, clicks and a double-click on a read row reach nothing under the dialog; Esc closes it alone, the keyboard back on the card that had it',
      [inside, !!q('.modal.rb-paste'), opened, document.activeElement === opener, !q('#dashReviewBoard').classList.contains('hidden')], [[true, [], 'review', false], false, [], true, true]);
    await settle();
    await sleep(900); // past a double-click's reach (modal.js SECOND_CLICK)
    const free = qa('.rb-card').find(c => { CB.reviewBoard.addPRs(); const at = mid(c), hit = document.elementFromPoint(...at) === q('#modalBack'); q('.modal.rb-paste .cancel').click(); return hit; });
    await settle();
    await sleep(900);
    CB.reviewBoard.addPRs();
    const at = mid(free);
    press(document.elementFromPoint(...at), 1, at);
    const below = document.elementFromPoint(...at);
    press(below, 2, at);
    const throughScrim = [!q('.modal.rb-paste'), below === free || free.contains(below), opened.slice()];
    await settle();
    await sleep(900);
    CB.reviewBoard.addPRs();
    const x = q('.modal.rb-paste .wm-x'), xAt = mid(x);
    press(x, 1, xAt);
    press(document.elementFromPoint(...xAt), 2, xAt);
    const throughX = [!q('.modal.rb-paste'), opened.slice()];
    await sleep(900);
    press(free, 1, at);
    check('r19 a double-click on the scrim over a card, or on ✕: its first click closes the dialog and its second, landing on the board, opens nothing; a click after it opens the card',
      [throughScrim, throughX, opened], [[true, true, []], [true, []], [free.dataset.id.replace(/^rb:/, '')]]);
    // Z5-03: Enter on a card with no space does what its click does, the request page; it creates nothing
    const posted = POSTS.length, bare = qa('.rb-card').find(c => /^Open review workspace$/.test(words(c.querySelector('[data-rb="open"]'))));
    opened.length = 0;
    bare.focus();
    key(bare, 'Enter');
    await sleep(100);
    check('Z5-03: Enter on a card without a space opens its request page, as a click does, and posts nothing', [opened, POSTS.length - posted], [[bare.dataset.id.replace(/^rb:/, '')], 0]);
    CB.reviewFlow = flowWas;
    await settle();

    // ---- the header's toolbar (r15): its row never wraps and the bar's slot may shrink below what the
    // bar holds, which ran Refresh on over Ask a question. At the Board's width for a 1280, 1440 and
    // 2560 window, with the workspace list folded to its rail and open, and at every 40px between, no
    // two of the header's controls draw on one another (each clipped to what its scrolling box shows)
    // and none passes the header's right edge, in one row; the teams show once
    CB.dash.show();
    CB.dash.setView('board');
    CB.dash.setBoardMode('review');
    await until(() => q('.bd-rbbar:not(.hidden) .rb-bar .rb-refresh'));
    const host = q('#host'), hostW = host.style.width;
    const seenBox = el => {
      const r = el.getBoundingClientRect();
      let box = { l: r.left, r: r.right, t: r.top, b: r.bottom };
      for (let p = el.parentElement; p; p = p.parentElement) {
        const cs = getComputedStyle(p);
        if (cs.overflowX === 'visible' && cs.overflowY === 'visible') continue;
        const c = p.getBoundingClientRect();
        box = { l: Math.max(box.l, c.left), r: Math.min(box.r, c.right), t: Math.max(box.t, c.top), b: Math.min(box.b, c.bottom) };
      }
      return box;
    };
    const CONTROLS = 'button, .bd-search, label.rb-check, .rb-seg, .rb-when';
    const headAt = async w => {
      host.style.width = w + 'px';
      dispatchEvent(new Event('resize')); // the runner's ResizeObserver never fires; a browser's does
      await sleep(60);
      const head = q('.bd-head'), hr = head.getBoundingClientRect();
      const shown = [...head.querySelectorAll(CONTROLS)].filter(e => e.getClientRects().length && !e.parentElement.closest(CONTROLS))
        .map(e => [words(e).slice(0, 16) || e.className, seenBox(e)]).filter(([, b]) => b.r - b.l > 0.5 && b.b - b.t > 0.5);
      const meet = [];
      for (let i = 0; i < shown.length; i++) for (let j = i + 1; j < shown.length; j++) {
        const [an, a] = shown[i], [bn, b] = shown[j];
        if (a.l < b.r - 0.5 && b.l < a.r - 0.5 && a.t < b.b - 0.5 && b.t < a.b - 0.5) meet.push(`${an} × ${bn}`);
      }
      const teams = [...head.querySelectorAll('.rb-chip')].filter(e => e.getClientRects().length && seenBox(e).r - seenBox(e).l > 0.5).map(e => e.dataset.team);
      return { w, meet, past: shown.filter(([, b]) => b.r > hr.right + 0.5).map(([n]) => n), rows: Math.max(...shown.map(([, b]) => b.t)) < Math.min(...shown.map(([, b]) => b.b)) ? 1 : 2, twice: teams.filter((t, i) => teams.indexOf(t) !== i) };
    };
    const WINDOWS = { 1280: [1218, 960], 1440: [1378, 1120], 2560: [2498, 2240] };
    for (const [win, widths] of Object.entries(WINDOWS)) {
      const got = [];
      for (const w of widths) got.push(await headAt(w));
      check(`TB-1: a ${win}px window, the workspace list folded and open (${widths.join(', ')}px Board): no two toolbar controls meet, none passes the header's edge, one row, each team once`,
        got, widths.map(w => ({ w, meet: [], past: [], rows: 1, twice: [] })));
    }
    const sweep = [];
    for (let w = 960; w <= 2520; w += 40) { const at = await headAt(w); if (at.meet.length || at.past.length || at.rows !== 1 || at.twice.length) sweep.push(at); }
    check('TB-2: every 40px of Board from 960 to 2520: no two toolbar controls meet or pass the header\'s edge, in one row, each team once', sweep, []);
    // the ladder (fitBar): what each width has let go, in the order it lets go; the words that say what
    // a button does go last, Add PRs shortening to Add before its icon alone
    const LADDER = ['Refresh', 'Ask a question', 'the mode switch', 'Clean up', 'the tabs', 'Add', 'its icon alone'];
    const ladderAt = async w => {
      await headAt(w);
      const on = s => !!q(s) && q(s).getClientRects().length > 0 && parseFloat(getComputedStyle(q(s)).fontSize) > 0;
      const shown = s => !!q(s) && q(s).getClientRects().length > 0;
      return [!on('.rb-refresh .bd-label'), !on('.bd-ask .bd-label'), !on('.bd-mode-l'), !on('.rb-cleanup .bd-label'), !on('.bd-tab-label'),
        !on('.rb-addprs .bd-label'), !shown('.rb-addprs .bd-label')];
    };
    const goneOf = steps => LADDER.filter((_, i) => steps[i]);
    const ladderOrder = [];
    for (let w = 960; w <= 1400; w += 20) { const steps = await ladderAt(w); if (steps.some((g, i) => g && steps.slice(0, i).some(k => !k))) ladderOrder.push({ w, gone: goneOf(steps) }); }
    check('TB-3: the words go in the ladder\'s order as the Board narrows: Refresh, Ask a question, the mode switch, Clean up, the tabs, then Add PRs says Add, then its icon alone',
      ladderOrder, []);
    const nameAt = s => [q(s).getAttribute('aria-label'), !!q(s).title];
    const named = async w => { await headAt(w); return [nameAt('.rb-refresh'), nameAt('.bd-ask'), nameAt('.rb-cleanup'), nameAt('.rb-addprs')]; };
    check('TB-3: down to its icon, a button keeps its name and its tooltip',
      await named(960), [['Refresh', true], ['Ask a question', true], ['Clean up 1', true], ['Add PRs', true]]);
    const addWords = () => { const b = q('.rb-addprs .bd-label'); return [words(b) + (parseFloat(getComputedStyle(b).fontSize) ? '' : ' → ' + getComputedStyle(b, '::after').content)]; };
    const ladderAtWindows = {};
    for (const w of [1120, 1218, 1378]) ladderAtWindows[w] = { gone: goneOf(await ladderAt(w)), add: addWords() };
    check('TB-3: at the Board of a 1440px window (1378), of a 1280px one (1218) and of a 1440px one with the workspace list open (1120), Add PRs keeps its words; Refresh and Ask a question go first',
      [ladderAtWindows[1378], ladderAtWindows[1218], ladderAtWindows[1120]],
      [{ gone: [], add: ['Add PRs'] }, { gone: LADDER.slice(0, 2), add: ['Add PRs'] }, { gone: LADDER.slice(0, 3), add: ['Add PRs'] }]);
    // w121b: one gap between any two parts of the bar shown, the 8px of its gap: a row of team chips
    // none of which shows is not drawn, and the spacer's room is its width alone, none at 0; where the
    // spacer has room it pushes the buttons right, the only gap wider than the rest
    const gapsAt = () => {
      const bar = q('.bd-rbbar .rb-bar'), parts = [...bar.children].filter(c => c.getClientRects().length && getComputedStyle(c).display !== 'none');
      const out = [];
      let prev = null, pushed = false;
      for (const c of parts) {
        const r = c.getBoundingClientRect();
        if (c.classList.contains('spacer')) { pushed = r.width > 0.5; continue; }
        if (r.width < 0.5) continue; // a part with nothing drawn: the gap is read across it
        if (prev && !pushed) out.push(Math.round((r.left - prev.right) * 10) / 10);
        prev = r; pushed = false;
      }
      return out;
    };
    const evenAt = {};
    for (const w of [1120, 1218, 1378, 1440, 1600]) { await headAt(w); evenAt[w] = [...new Set(gapsAt())]; }
    check('w121b: from a 1120px Board to a 1600px one, every gap between two parts of the bar shown is its 8px',
      evenAt, { 1120: [8], 1218: [8], 1378: [8], 1440: [8], 1600: [8] });
    {
      // a row of team chips none of which is pressed or yours (the walk's: its chips all with the
      // filters) is not drawn, and takes no gap
      await headAt(1218);
      const row = q('.bd-rbbar .rb-bar > .rb-chips'), chips = [...row.querySelectorAll('.rb-chip')];
      const was = chips.map(c => [c.getAttribute('aria-pressed'), c.classList.contains('rb-mine')]);
      for (const c of chips) { c.setAttribute('aria-pressed', 'false'); c.classList.remove('rb-mine'); }
      const got = [chips.length > 0, getComputedStyle(row).display, [...new Set(gapsAt())]];
      chips.forEach((c, i) => { c.setAttribute('aria-pressed', was[i][0]); c.classList.toggle('rb-mine', was[i][1]); });
      check('w121b: at 1218, a row of team chips none of which shows is not drawn; the gaps stay 8px', got, [true, 'none', [8]]);
    }
    let short = null;
    for (let w = 1120; w >= 800 && !short; w -= 10) { const g = goneOf(await ladderAt(w)); if (g.length === 6) short = { gone: g, add: addWords() }; }
    check('TB-3: narrower still, Add PRs says Add before it comes down to its icon',
      short, { gone: LADDER.slice(0, 6), add: ['Add PRs → "Add"'] });
    await headAt(2240);
    const fbtn = q('.rb-fbtn');
    const folded = [fbtn.getClientRects().length > 0, q('.rb-fpop').getClientRects().length];
    fbtn.click();
    await settle();
    const fpop = q('.rb-filters.open .rb-fpop');
    check('TB-4: a 2240px Board whose filters do not fit in the row folds them behind Filters, whose popup then has the teams',
      [folded, !!fpop && getComputedStyle(fpop).display, fpop ? [...fpop.querySelectorAll('.rb-popchips .rb-chip')].filter(e => e.getClientRects().length).length > 1 : false], [[true, 0], 'flex', true]);
    fbtn.click();
    await settle();
    await headAt(2498);
    check('TB-5: a 2498px Board has the filters in the row and no Filters button', [q('.rb-fbtn').getClientRects().length, q('.rb-bar .rb-seg') && q('.rb-bar .rb-seg').getClientRects().length > 0], [0, true]);
    host.style.width = hostW;
    dispatchEvent(new Event('resize'));
    {
      // perf2: a read of the list names the answer held; the server's 304 keeps it as it is, and a
      // list that changed is read and taken in
      await CB.reviewBoard.refresh();
      const held = CB.reviewBoard.answer(), named = TAGGED.length;
      await CB.reviewBoard.refresh();
      const same = [!!TAGGED[named], CB.reviewBoard.answer() === held];
      const was = LIST.prs[0].title;
      LIST.prs[0].title = 'Retitled';
      await CB.reviewBoard.refresh();
      const moved = [TAGGED.at(-1) === TAGGED[named], CB.reviewBoard.answer() !== held, CB.reviewBoard.answer().prs[0].title];
      LIST.prs[0].title = was;
      await CB.reviewBoard.refresh();
      check('perf2: a read of the list names the answer held: a 304 keeps it, a list that changed is taken in', [same, moved], [[true, true], [true, true, 'Retitled']]);
    }
  } catch (err) { OUT.error = String(err && err.stack || err); }
  check('the page threw no error', ERRORS, []);
  OUT.passed = `${OUT.cases.filter(x => x.ok).length} of ${OUT.cases.length}`;
  document.getElementById('out').textContent = JSON.stringify(OUT, null, 1);
})();
