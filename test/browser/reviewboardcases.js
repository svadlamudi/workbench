'use strict';
// reviewboardcases.js: the browser tests of the Board's Review mode (web/reviewboard.js), run in
// reviewboard.html (run.mjs): the mode switch drawing the review board in its host, one read of the
// list for it and the spaces read beside it, the lanes in their order with their counts and each
// group in its lane (a review space's in Reviewing, a merged one in Merged), an empty lane's hint, a
// card's words and rows, Open review workspace posting the review space and following it, Open and
// Run reviewer on the card a review space holds, a lane folding to a strip and back, the card's menu
// with Copy Link and Remove from review board (dismissed in the store until it changes), Show removed
// and Restore, the bar: the Review mode's count, / and Esc on the search box, the search narrowing the
// lanes, a team chip bringing another team's PRs and Keep on review board keeping one, CI and its ✕,
// Drafts; Refresh asking for ?fresh=1; a PR's other reviews; the ticket's merged PRs and a space's
// closed PR from GET /api/prs/reviews/extra; then, the tickets placed in Jira, Card Parent folding a
// sub-task's card into its parent's and Rows Epic splitting the lanes into a folding row per epic;
// Unreviewed and Esc clearing it; a message announcing PRs pasted on the board starting a card of its
// PRs (one read by its link), a paste into the search box or without a PR link left be, Add PRs…
// reading a message, Add starting its card and Add & Start Review its review too, Start Review…, and
// Remove taking a pasted card off; Add Slack PRs on the bar, a Slack link pasted on the board filling
// it, Add reading the message into a card that keeps its link and then reacting to it (a reaction
// refused a toast), a read failing kept in the dialog; a card dragged onto a lane (each lane saying what a drop there
// does): kept in Waiting on author by hand, refused by Merged, its review started by Reviewing; Move to
// and Return to; Clean up counting the spaces whose PRs are all done, previewing each and cleaning up the
// checked ones. It writes {cases:
// [{label, ok, got, want}], error} into #out.
(async () => {
  const OUT = { cases: [] };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 6000) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) return false; await sleep(10); } return true; }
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
  const labels = items => items.map(i => (typeof i === 'string' ? i : i.hidden ? `(${i.label})` : i.label));

  try {
    CB.dash.show();
    CB.dash.setView('board');
    CB.dash.setBoardMode('review');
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
    check('an empty lane says why', words(q('.rb-lane[data-lane="approved"] .lane-empty')), 'Nothing you approved is still open.');
    const abc = card('ABC-12');
    check('a card: its summary, team and authors, a row per PR, its key and Open review workspace', [
      words(abc.querySelector('.bc-title')), words(abc.querySelector('.bc-meta')), [...abc.querySelectorAll('.rb-ref')].map(words),
      [...abc.querySelectorAll('.rb-pr .dash-chip')].map(words), buttons(abc)], [
      'Page the export', 'Team Red · alice', ['worker#9', 'api#175', 'web#12'], ['approved', 'requested', 'pushed since'], ['Open review workspace']]);
    check('a merged card says when it merged', [words(card('PROJ-200').querySelector('.rb-age')), words(card('PROJ-200').querySelector('.rb-merged'))], ['merged 1d ago', '1d']);
    check('the card a review space holds offers Run reviewer and Open', buttons(card('ABC-14')), ['Run reviewer', 'Open']);

    // ---- the bar: the count, the search box, the team chips, CI and Drafts
    check('Review counts the PRs asking your review, the Reviews tab gone', [words(q('.bd-review-badge')), [...document.querySelectorAll('#dash .bd-tab')].map(e => e.dataset.view)],
      ['3', ['today', 'board', 'queue']]);
    check('the bar: the team chips counting what each brings, yours pressed; CI All, Card Ticket, Rows None; Drafts off', [
      qa('.rb-chip').map(c => [words(c.querySelector('.bd-label')), words(c.querySelector('.rb-n')), c.getAttribute('aria-pressed')]),
      qa('.rb-opt[aria-pressed="true"]').map(words), q('.rb-drafts').checked, words(q('.rb-shown'))],
    [[['All', '8', 'false'], ['Team Red', '4', 'true'], ['Team Blue', '2', 'false'], ['No team', '2', 'false']], ['All', 'Ticket', 'None'], false, '']);
    key(q('.rb-lanes'), '/');
    check('/ on the board takes its search box', document.activeElement === q('.rb-search-in'), true);
    type('abc-12');
    check('the search keeps the cards it matches, says how many of all, and the store keeps it', [names(), words(q('.rb-filter')), store.get('reviews.prefs').ticket], [
      { toreview: [], reviewing: [], rereview: ['ABC-12'], waiting: [], approved: [], merged: [] }, '1 of 5 cards', 'abc-12']);
    check('an empty lane says the filters hide its cards', words(q('.rb-lane[data-lane="toreview"] .lane-empty')), 'Nothing here matches the filters.');
    key(q('.rb-search-in'), 'Escape');
    check('Esc clears it', [q('.rb-search-in').value, qa('.rb-card').length, q('.rb-filter')], ['', 5, null]);
    key(q('.rb-search-in'), 'Escape');
    check('and again leaves it for the lanes', document.activeElement === q('.rb-lanes'), true);
    type('dave');
    check('it matches an author too', names().waiting, ['PROJ-123']);
    type('');

    q('.rb-chip[data-team="team-blue"]').focus();
    q('.rb-chip[data-team="team-blue"]').click();
    check('Team Blue brings its PRs onto the board, the chip pressed and kept', [names().toreview, q('.rb-chip[data-team="team-blue"]').getAttribute('aria-pressed'), store.get('reviews.prefs').teams,
      document.activeElement === q('.rb-chip[data-team="team-blue"]')], [['PROJ-124', 'worker#7'], 'true', ['team-red', 'team-blue'], true]);
    let items = menuOf('PROJ-124');
    check('a card a chip brings offers Keep on review board', labels(items).slice(-2), ['Keep on Review Board', 'Remove from Review Board']);
    items.find(i => i.label === 'Keep on Review Board').action();
    check('Keep tracks its PRs', [Object.keys(store.get('reviews.tracked', {})), TOASTS.pop()], [['https://github.com/acme/web/pull/20'], 'Kept PROJ-124 on the review board']);
    q('.rb-chip[data-team="team-blue"]').click();
    check('it stays once the chip is let go', [names().toreview, labels(menuOf('PROJ-124')).slice(-2)], [['PROJ-124', 'worker#7'], ['(Keep on Review Board)', 'Remove from Review Board']]);
    menuOf('PROJ-124').find(i => i.label === 'Remove from Review Board').action();
    check('Remove untracks it, off the board', [names().toreview, store.get('reviews.tracked'), TOASTS.pop()], [['worker#7'], {}, 'Removed PROJ-124 from the review board']);
    q('.rb-chip[data-team="team-red"]').click();
    check('letting go of your team empties the board but for the teams pressed', qa('.rb-card').length, 0);
    q('.rb-chip[data-team="*"]').click();
    check('All shows every team\'s', [names().toreview, q('.rb-chip[data-team="*"]').getAttribute('aria-pressed')], [['PROJ-124', 'worker#11', 'worker#7'], 'true']);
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
      [true, 0, { toreview: true }]);
    q('.rb-lane[data-lane="toreview"] .lane-strip').click();
    check('the strip unfolds it', [q('.rb-lane[data-lane="toreview"]').classList.contains('folded'), store.get('reviewboard.folds')], [false, {}]);

    items = menuOf('https://github.com/acme/worker/pull/7');
    check('a card\'s menu: its space, Start Review…, Move to, each PR on GitHub, Copy Link, Remove from review board', labels(items),
      ['Open Review Workspace', 'Start Review…', '(Run Reviewer)', '-', 'Move to', '(Return to To review)', '-', 'Open worker#7 on GitHub', 'Copy Link', '(Open Slack Message)', '-', '(Keep on Review Board)', 'Remove from Review Board']);
    items.find(i => i.label === 'Copy Link').action();
    check('Copy Link copies its link', COPIES, [['https://github.com/acme/worker/pull/7', 'the PR\'s link']]);
    items.find(i => i.label === 'Remove from Review Board').action();
    check('Remove from review board takes it off, dismissed until it changes',
      [qa('.rb-lane[data-lane="toreview"] .rb-card').length, Object.keys(store.get('reviews.dismissed', {})), TOASTS.pop(), words(q('.bd-review-badge'))],
      [0, ['https://github.com/acme/worker/pull/7'], 'Removed worker#7 from the review board until it changes', '2']);
    q('[data-rb="dismissed"]').click();
    check('Show 1 removed PR brings it back, dimmed', [words(q('[data-rb="dismissed"]')), card('https://github.com/acme/worker/pull/7').classList.contains('rb-gone')], ['Hide 1 removed PR', true]);
    menuOf('https://github.com/acme/worker/pull/7').find(i => i.label === 'Restore to Review Board').action();
    check('Restore puts it back on the board', [store.get('reviews.dismissed'), card('https://github.com/acme/worker/pull/7').classList.contains('rb-gone'), q('[data-rb="dismissed"]'), TOASTS.pop()],
      [{}, false, null, 'Restored worker#7 to the review board']);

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
      words(card('ABC-30').querySelector('.rb-age'))], [['ABC-30', 'PROJ-200'], 'closed', 'closed 1d ago']);

    // ---- a message announcing PRs, pasted on the board or into Add PRs…
    EXTRA.push({ url: 'https://github.com/acme/lib/pull/5', repo: 'acme/lib', number: 5, title: 'Widget lib', author: 'carol', created: ago(600), updated: ago(60),
      additions: 1, deletions: 1, files: 1, key: '', ticket: null, team: { id: '', name: '' }, mine: false, section: 'other', merged: '', closed: '', reviews: [] });
    const paste = (el, text) => { const dt = new DataTransfer(); dt.setData('text/plain', text); const ev = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }); el.dispatchEvent(ev); return ev.defaultPrevented; };
    const asks = EXTRA_ASKS.length;
    const left = document.createElement('div');
    left.className = 'modal hidden'; // as the artifacts' lightbox stays once shown: a dialog closed does not stop a paste
    document.body.appendChild(left);
    check('a paste of a message linking PRs on the board is taken, and fills Add PRs, Add & Start Review ready', [
      paste(q('.rb-lanes'), '[NEW-7]: Ship the widget\nWeb: https://github.com/acme/web/pull/20\nLib: <https://github.com/acme/lib/pull/5|lib#5>'),
      q('.modal.rb-paste textarea').value.split('\n')[0], q('.modal.rb-paste .rb-paste-read').innerText.split('\n'), words(document.activeElement)],
    [true, '[NEW-7]: Ship the widget', ['NEW-7 Ship the widget', 'acme/web/pull/20', 'acme/lib/pull/5'], 'Add & Start Review']);
    q('.modal.rb-paste .add').click();
    check('Add keeps it in the store as a card of its PRs, and starts no review', [store.get('reviews.pasted').map(g => [g.key, g.title, g.urls]), TOASTS.pop(), REVIEW_DIALOGS.length, !!q('.modal.rb-paste')],
      [[['NEW-7', 'Ship the widget', ['https://github.com/acme/web/pull/20', 'https://github.com/acme/lib/pull/5']]], 'Added NEW-7 to the review board: 2 PRs, 1 of them read from GitHub', 0, false]);
    await until(() => EXTRA_ASKS.length > asks && !!card('NEW-7') && card('NEW-7').querySelectorAll('.rb-pr').length === 2);
    check('the board asks after its link and key, and its card holds another team\'s PR and the one read by its link',
      [EXTRA_ASKS[EXTRA_ASKS.length - 1].urls.includes('https://github.com/acme/lib/pull/5'), EXTRA_ASKS[EXTRA_ASKS.length - 1].keys.includes('NEW-7'),
        words(card('NEW-7').querySelector('.bc-title')), [...card('NEW-7').querySelectorAll('.rb-ref')].map(words), names().toreview],
    [true, true, 'Ship the widget', ['web#20', 'lib#5'], ['NEW-7', 'worker#7']]);
    menuOf('NEW-7').find(i => i.label === 'Start Review…').action();
    check('Start Review… fills Open Review Workspace with its key and PRs', REVIEW_DIALOGS.pop(), { key: 'NEW-7', urls: ['https://github.com/acme/web/pull/20', 'https://github.com/acme/lib/pull/5'] });
    check('a paste into the search box, or without a PR link, is left be', [paste(q('.rb-search-in'), 'https://github.com/acme/web/pull/1'), paste(q('.rb-lanes'), 'PROJ-1 soon'),
      !!q('.modal.rb-paste')], [false, false, false]);
    q('[data-rb="add"]').click();
    const dlg = q('.modal.rb-paste');
    check('Add PRs shows a box for the message, Add and Add & Start Review off while it links no PR', [!!dlg, document.activeElement === dlg.querySelector('textarea'),
      dlg.querySelector('.add').disabled, dlg.querySelector('.ok').disabled, q('#modalBack').classList.contains('hidden')], [true, true, true, true, false]);
    const box = dlg.querySelector('textarea');
    box.value = 'Review please\nhttps://github.com/acme/worker/pull/11';
    box.dispatchEvent(new Event('input', { bubbles: true }));
    check('it says what it reads of it, a line each', [dlg.querySelector('.rb-paste-read').innerText.split('\n'), dlg.querySelector('.ok').disabled], [['Review please', 'acme/worker/pull/11'], false]);
    dlg.querySelector('.ok').click();
    check('Add & Start Review adds its card, named by its PR as it has no key, closes, and starts its review under a no-ticket key', [!!q('.modal.rb-paste'), q('#modalBack').classList.contains('hidden'),
      words(card('paste:https://github.com/acme/worker/pull/11').querySelector('.bc-title')), TOASTS.pop(), REVIEW_DIALOGS.pop()],
    [false, true, 'Review please', 'Added Review please to the review board: 1 PR', { key: 'nt-review-please', urls: ['https://github.com/acme/worker/pull/11'] }]);
    menuOf('NEW-7').find(i => i.label === 'Remove from Review Board').action();
    check('Remove takes a pasted card off and out of the store', [!!card('NEW-7'), store.get('reviews.pasted').map(g => g.title)], [false, ['Review please']]);

    // ---- Add Slack PRs: a Slack message's link, read by the server into a card that keeps it
    const SLINK = 'https://acme.slack.com/archives/C0123ABCD/p1700000000123456';
    check('the profile has Add Slack PRs, which the bar offers beside Add PRs', [q('.rb-addslack').classList.contains('hidden'), words(q('.rb-addslack'))], [false, 'Add Slack PRs']);
    SLACK.read = [200, { link: SLINK, channel: 'C0123ABCD', ts: '1700000000.123456', text: '[NEW-9]: From chat\nLib: https://github.com/acme/lib/pull/5', prs: ['https://github.com/acme/lib/pull/5'], react: true }];
    SLACK.react = [502, { error: 'cannot add :eyes: to the Slack message: missing_scope' }];
    const posts = POSTS.length;
    check('a Slack message\'s link pasted on the board fills Add Slack PRs, Add & Start Review ready', [paste(q('.rb-lanes'), ` ${SLINK}?cid=C0123ABCD `),
      q('.modal.rb-slackadd .rb-slack-link').value, words(q('.modal.rb-slackadd .rb-slack-read')), words(document.activeElement), !!q('.modal.rb-paste')],
    [true, SLINK, 'Add reads the message in Slack.', 'Add & Start Review', false]);
    q('.modal.rb-slackadd .add').click();
    await until(() => !!card('NEW-9') && POSTS.length >= posts + 2 && TOASTS.length >= 2);
    check('Add reads the message, starts its card keeping the link, then reacts to it; a reaction refused is a toast, the card stays', [
      POSTS.slice(posts).map(x => [x.path, x.body.link]), !!q('.modal.rb-slackadd'), store.get('reviews.pasted').find(g => g.key === 'NEW-9'),
      card('NEW-9').querySelector('.rb-slack').getAttribute('href'), TOASTS.slice(-2), REVIEW_DIALOGS.length],
    [[['/api/reviews/slack', SLINK], ['/api/reviews/slack/react', SLINK]], false,
      { key: 'NEW-9', title: 'From chat', urls: ['https://github.com/acme/lib/pull/5'], at: store.get('reviews.pasted').find(g => g.key === 'NEW-9').at, slack: SLINK },
      SLINK, ['Added NEW-9 to the review board: 1 PR, 1 of them read from GitHub', 'The card is on the board, but cannot add :eyes: to the Slack message: missing_scope'], 0]);
    items = menuOf('NEW-9');
    check('its menu opens the Slack message', labels(items).includes('Open Slack Message'), true);
    items.find(i => i.label === 'Remove from Review Board').action();
    q('[data-rb="add-slack"]').click();
    const sd = q('.modal.rb-slackadd'), link = sd.querySelector('.rb-slack-link');
    link.value = 'https://github.com/acme/web/pull/1';
    link.dispatchEvent(new Event('input', { bubbles: true }));
    check('Add Slack PRs takes only a Slack message\'s link', [document.activeElement === link, words(sd.querySelector('.rb-slack-read')), sd.querySelector('.add').disabled, sd.querySelector('.ok').disabled],
      [true, 'It is not a Slack message\'s link.', true, true]);
    link.value = SLINK;
    link.dispatchEvent(new Event('input', { bubbles: true }));
    SLACK.read = [502, { error: 'the message could not be read: not_in_channel' }];
    sd.querySelector('.ok').click();
    await until(() => !sd.querySelector('.rb-slack-read .spin') && /not_in_channel/.test(words(sd.querySelector('.rb-slack-read'))));
    check('a read that failed says why in the dialog, which stays, and starts nothing', [words(sd.querySelector('.rb-slack-read')), !!q('.modal.rb-slackadd'), REVIEW_DIALOGS.length, !!card('NEW-9')],
      ['Cannot read the message: the message could not be read: not_in_channel', true, 0, false]);
    key(link, 'Escape');
    check('Esc closes it', [!!q('.modal.rb-slackadd'), q('#modalBack').classList.contains('hidden')], [false, true]);

    SLACK.read = [200, { link: SLINK, channel: 'C0123ABCD', ts: '1700000000.123456', react: false, prs: [],
      text: 'Still need approvals:\n[NEW-11]: First thing\n• github.com/acme/lib/pull/11\n[NEW-12]: Second thing\n• github.com/acme/lib/pull/12\n• github.com/acme/web/pull/12' }];
    for (const n of [11, 12]) EXTRA.push({ url: `https://github.com/acme/lib/pull/${n}`, repo: 'acme/lib', number: n, title: `Lib ${n}`, author: 'carol', created: ago(600), updated: ago(60),
      additions: 1, deletions: 1, files: 1, key: '', ticket: null, team: { id: '', name: '' }, mine: false, section: 'other', merged: '', closed: '', reviews: [] });
    const runs = RUNS.length, extraAsks = EXTRA_ASKS.length;
    q('[data-rb="add-slack"]').click();
    q('.modal.rb-slackadd .rb-slack-link').value = SLINK;
    q('.modal.rb-slackadd .rb-slack-link').dispatchEvent(new Event('input', { bubbles: true }));
    q('.modal.rb-slackadd .ok').click();
    await until(() => STARTED.length >= 2 && RUNS.length >= runs + 2 && EXTRA_ASKS.length > extraAsks && !!card('NEW-11') && !!card('NEW-12'));
    check('a message announcing two tickets is a card each, both keeping the link, and Add & Start Review starts each one\'s review space and reviewer without the dialog', [
      store.get('reviews.pasted').filter(g => /^NEW-1[12]$/.test(g.key)).map(g => [g.key, g.title, g.urls, g.slack]), TOASTS.at(-1),
      STARTED.map(r => [r.key, r.urls]), RUNS.slice(runs), REVIEW_DIALOGS.length],
    [[['NEW-11', 'First thing', ['https://github.com/acme/lib/pull/11'], SLINK], ['NEW-12', 'Second thing', ['https://github.com/acme/lib/pull/12', 'https://github.com/acme/web/pull/12'], SLINK]],
      'Added 2 cards (NEW-11, NEW-12) to the review board: 3 PRs, 2 of them read from GitHub',
      [['NEW-11', ['https://github.com/acme/lib/pull/11']], ['NEW-12', ['https://github.com/acme/lib/pull/12', 'https://github.com/acme/web/pull/12']]], ['/rs/NEW-11', '/rs/NEW-12'], 0]);
    menuOf('NEW-11').find(i => i.label === 'Remove from Review Board').action();
    check('removing one ticket\'s card leaves the other\'s', [!!card('NEW-11'), qa('.rb-card').map(c => c.dataset.id).filter(x => /NEW-1[12]|lib\/pull\/12|web\/pull\/12/.test(x))], [false, ['rb:NEW-12']]);
    menuOf('NEW-12').find(i => i.label === 'Remove from Review Board').action();

    for (const n of [13, 14]) EXTRA.push({ url: `https://github.com/acme/lib/pull/${n}`, repo: 'acme/lib', number: n, title: `Lib ${n}`, author: 'carol', created: ago(600), updated: ago(60),
      additions: 1, deletions: 1, files: 1, key: '', ticket: null, team: { id: '', name: '' }, mine: false, section: 'other', merged: '', closed: '', reviews: [] });
    const slackKey = async (n, meta) => {
      SLACK.read = [200, { link: SLINK, channel: 'C0123ABCD', ts: '1700000000.123456', react: false, prs: [], text: `[NEW-${n}]: Keyed\n• github.com/acme/lib/pull/${n}` }];
      q('[data-rb="add-slack"]').click();
      const box = q('.modal.rb-slackadd .rb-slack-link');
      box.value = SLINK;
      box.dispatchEvent(new Event('input', { bubbles: true }));
      box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: meta, bubbles: true, cancelable: true }));
      await until(() => !q('.modal.rb-slackadd') && !!card(`NEW-${n}`));
    };
    const dialogs = REVIEW_DIALOGS.length;
    await slackKey(13, false);
    check('Enter in the link box is Add & Start Review, the primary button', REVIEW_DIALOGS.slice(dialogs).map(r => r.key), ['NEW-13']);
    await slackKey(14, true);
    check('⌘Enter is Add alone', [REVIEW_DIALOGS.slice(dialogs).map(r => r.key), !!card('NEW-14')], [['NEW-13'], true]);
    for (const n of [13, 14]) menuOf(`NEW-${n}`).find(i => i.label === 'Remove from Review Board').action();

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
    const forceOf = i => qa('.rb-clean .cu-row')[i].querySelector('.cu-force');
    const picks = () => qa('.rb-clean .cu-pick').map(b => [b.checked, b.disabled]);
    check('only the blocked row Force would clean up offers Force', qa('.rb-clean .cu-force').map(f => f.classList.contains('hidden')), [true, false]);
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
    await until(() => qa('.rb-clean .cu-row[data-state="cleaned"]').length === 1 && qa('.rb-clean .cu-row[data-state="failed"]').length === 1 && words(cleanBtn()) === 'Clean up1');
    check('Clean up runs the checked ones, forcing the Force one, closes their tabs, toasts and reads the spaces again', [rowsNow().map(r => r.slice(2)),
      POSTS.filter(x => x.path === '/api/askspaces/cleanup').pop().body, CLOSED, TOASTS.pop(), words(q('.rb-clean .btn.cancel')), qa('.rb-clean .cu-forced').map(f => f.disabled)],
    [[['cleaned', true, 'Cleaned up; killed pr-190-sh; ended a review of 1 comment (1 draft)'], ['failed', true, 'cannot remove the worktree ~/code/spaces/pr-web-30/web: busy']],
      { paths: [P190, P30], force: [P30] }, [P190], 'Cleaned up pr-190; pr-web-30 not: cannot remove the worktree ~/code/spaces/pr-web-30/web: busy', 'Close', [true, true]]);
    q('.rb-clean .btn.cancel').click();
    check('Close shuts the dialog', !!q('.rb-clean'), false);

    CB.dash.setBoardMode('implementation');
    check('Implementation hides the review board', q('#dashReviewBoard').classList.contains('hidden'), true);
  } catch (err) { OUT.error = String(err && err.stack || err); }
  check('the page threw no error', ERRORS, []);
  OUT.passed = `${OUT.cases.filter(x => x.ok).length} of ${OUT.cases.length}`;
  document.getElementById('out').textContent = JSON.stringify(OUT, null, 1);
})();
