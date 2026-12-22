'use strict';
// shipcases.js: the browser test of shipping a ticket's PRs, run in ship.html (run.mjs): the PRs pane
// maximized for a ticket's space is the same pane grown (its tabs and rows, no other screen): the PRs
// in merge order, each with its CI and state, the commits not pushed and Push fix as the primary;
// Mark N drafts ready for review… in the pane's ⋯ asks once for every draft, then marks each ready; with
// all approved and green the pane turns to its Merge tab, whose server run merges in order and stops
// on a CI failure, Retry going on once it is green; while it waits on a PR's CI, Pause after this PR
// and Resume sit beside its sentence. The PR beside the rows is the first in view, never one in the
// Merged fold; with no open threads there is no threads column (the rows take the width), with some
// there are three; Feedback's badge is its Open count, a row's first words are plain (no emoji
// codes, no table marks), and its filter is one quieter line under the tabs. In a 2560 window
// (WIDE) it holds every tab to wide.js: no text cut beside free space.
// It writes {cases: [{label, ok, got, want}], error} into #out.
(async () => {
  const OUT = { cases: [] };
  const WIDE_TABLE = 'Callers:\n\n| Caller | status | from | to | What it exports today | What it should export |\n|---|---|---|---|---|---|\n| `InvoicesPage.handleExportClick` | yes | yes | yes | the filtered month, in the order the list shows | the same, streamed a page at a time |\n| `ReportsPage.monthlySummaryExport` | no | yes | yes | zero rows, because an empty status matches nothing | every status for the month |';
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 8000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(20); } return true; }
  const words = el => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
  const pane = $('#rpPRs');
  const tab = () => ($('.pp', pane) || { dataset: {} }).dataset.tab;
  const rows = () => [...pane.querySelectorAll('.pa-list .pp-pr')].map(r => [words($('.tp-id', r)), words($('.pp-ord', r)), $('.pa-g', r).dataset.st, words($('.tp-ev', r))]);
  const mrows = () => [...pane.querySelectorAll('.ps-row:not(.ps-step)')].map(r => [words($('.ps-ref', r)), words($('.ps-ci', r)), words($('.ps-chip', r))]);
  const acts = () => [...pane.querySelectorAll('.ps-head .ps-acts button')].map(words);
  const steps = () => [...pane.querySelectorAll('.ps-row.ps-step')].map(r => [words($('.ps-ref', r)), r.dataset.state]);
  const menu = label => CB.prs.menu().find(i => i.html && i.html.includes(label));
  const posts = path => POSTS.filter(p => p.path === path).map(p => p.body);
  const item = { path: SPACE, key: KEY };
  const primary = () => ['merge-run', 'push-fix', 'reply-pr'].find(id => PRIMARIES[id].applies(item)) || '';
  // yes answers the question a GitHub write asks first (hotfix r18h), once it shows
  const asked = () => document.querySelector('.cf-dialog:not(.mo-copy)');
  const yes = async () => { await until(() => !!asked()); asked().querySelector('.cf-ok').click(); await until(() => !asked()); };
  const refresh = () => CB.prs.refresh();

  // wideRun holds the pane maximized in a 2560 window to "no text cut beside free space": each tab,
  // the Pull requests tab with and without open threads, a thread opened.
  async function wideRun() {
    // the page's host is 640px for the other cases: here it is the maximized pane of a 2560 window
    Object.assign(document.getElementById('host').style, { width: '2440px', height: '1200px' });
    dispatchEvent(new Event('resize'));
    if (window.resized) resized();
    await sleep(400);
    const root = () => $('.pp', pane);
    await until(() => !!$('.pa-scale.pp-two', pane));
    check(wide.label('PRs, Pull requests with no open threads'), wide.cut(root()), []);
    if (!WIDE) { // feedback read of some PRs is never shown as the whole; a PR the inbox says waits on an answer is read with it
      const todayWas = CB.today, fetchWas = window.fetch, asked = [];
      let open, gate = null;
      window.fetch = async (url, opts) => { const u = new URL(url, 'http://wb.test'); if (u.pathname === '/api/prs/feedback') { const urls = u.searchParams.getAll('url'); asked.push(urls.map(x => x.split('/')[4]).join(',') || 'all'); if (!urls.length && gate) await gate; } return fetchWas(url, opts); };
      CB.today = { ...(todayWas || {}), inbox: () => ({ mine: [{ url: URLS.web, reasons: [{ code: 'new-comment' }] }] }) };
      await CB.prs.feedback(URLS.lib);
      await until(() => asked.length >= 2 && !CB.prs.busy());
      await sleep(100);
      gate = new Promise(r => { open = r; });
      CB.prs.tab('feedback');
      await until(() => !!$('.pp-from', pane) && asked.includes('all'));
      const all = $('[data-pp="readall"]', pane);
      check('feedback read of 2 PRs of 3 says so with one action for the rest, its counts say "of the PRs read"; the PR the inbox says waits was read unasked, and opening the tab reads them all',
        [asked.length, asked[1].split(',').length, asked[2], words($('.pp-from', pane)) === '2 of 3 PRs read', words(all), /of the 2 PRs read$/.test($('.pa-bar [data-pp-fc="open"]', pane).title), /of the 2 PRs read$/.test($('.pa-bar [data-pp-fc="reviews"]', pane).title)],
        [3, 1, 'all', true, 'Read all 3', true, true]);
      open();
      await until(() => !$('[data-pp="readall"]', pane) && !CB.prs.busy());
      check('once every PR was read the head says only when', [!$('.pp-from', pane) && /^read /.test(words($('.tp-head .pa-age', pane))), $('.pa-bar [data-pp-fc="open"]', pane).title], [true, 'Threads not resolved']);
      window.fetch = fetchWas; CB.today = todayWas;
      CB.prs.tab('prs');
      await until(() => tab() === 'prs');
    }
    FB[URLS.lib] = [{ id: 'T1', kind: 'thread', url: URLS.lib + '#discussion_r1', author: 'dave', at: '2026-12-17T12:00:00Z', body: 'Please rename it: the name says less than the old one did.', rel: 'lib/export.go', path: 'export.go', line: 3, resolved: false, outdated: false },
      { id: 'T9', kind: 'thread', url: URLS.lib + '#discussion_r9', author: 'erin', at: '2026-12-17T11:00:00Z', body: WIDE_TABLE, rel: 'lib/export.go', path: 'export.go', line: 9, resolved: false, outdated: false },
      { id: 'R1', kind: 'review', url: URLS.lib + '#pullrequestreview-1', author: 'ci-bot', bot: true, at: '2026-12-17T12:02:00Z', body: ':yellow_circle: Database no change\n\n| Level | Impact |\n|---|---|\n| low | none |', resolved: false, outdated: false }];
    await CB.prs.refresh();
    CB.prs.tab('feedback');
    await until(() => tab() === 'feedback' && pane.querySelectorAll('.pp-fb-row').length >= 1 && !CB.prs.busy());
    check(wide.label('PRs, Feedback'), wide.cut(root()), []);
    $('.pp-fb-row .tp-cr', pane).click();
    await until(() => !!$('.pp-fb-row[data-open]', pane));
    check(wide.label('PRs, Feedback with a thread open'), wide.cut(root()), []);
    { const row = root().querySelector('.pp-fb-row[data-open]'), x = row && row.querySelector('.tp-crx'), w = el => (el ? el.getBoundingClientRect().width : 0), em = x ? parseFloat(getComputedStyle(x).fontSize) : 0;
      const parts = x ? [...x.children].filter(el => el.matches('.pp-md, .pp-rp, .pp-rbox, .pp-reply, .tp-btns') && el.getClientRects().length) : [];
      const btn = row && row.querySelector('.tp-cr'); if (btn) btn.focus();
      check('an opened thread keeps a reading measure in a wide pane: its words, reply box and actions stop well short of the pane, and its row\'s last cell stays clear of the ⋯',
        [w(root()) > 1500, parts.length >= 2, parts.every(el => w(el) <= em * 80), !!btn && parseFloat(getComputedStyle(btn).paddingRight) >= 30], [true, true, true, true]); }
    // a table in a thread scrolls in its own box, its words whole; the reply box grows with what is typed
    { const r9 = root().querySelector('.pp-fb-row[data-id="T9"]');
      if (!r9.hasAttribute('data-open')) r9.querySelector('.tp-cr').click();
      await until(() => !!root().querySelector('.pp-fb-row[data-id="T9"][data-open] .pp-md table'), 4000);
      const row = root().querySelector('.pp-fb-row[data-id="T9"]'), x = row.querySelector('.tp-crx'), tb = x.querySelector('.pp-md table'), cs = tb ? getComputedStyle(tb) : {};
      const yes = tb ? [...tb.querySelectorAll('td')].find(td => td.textContent.trim() === 'yes') : null, th = tb ? tb.querySelector('th') : null;
      check('a table in an opened thread is a table that scrolls in its own box: it never widens the thread, a short word stays on one line, the head lines up with its cells',
        [!!tb && cs.display, !!tb && tb.getBoundingClientRect().right <= x.getBoundingClientRect().right + 1, !!yes && (() => { const r = document.createRange(); r.selectNodeContents(yes); return r.getClientRects().length; })() === 1, !!th && getComputedStyle(th).textAlign],
        ['block', true, true, 'left']);
      row.querySelector('.pp-rbox').click();
      await until(() => !!root().querySelector('.pp-fb-row[data-id="T9"] .pp-reply textarea'), 3000);
      const ta = () => root().querySelector('.pp-fb-row[data-id="T9"] .pp-reply textarea'), h0 = ta().clientHeight;
      ta().value = 'one\ntwo\nthree\nfour\nfive\nsix\nseven';
      ta().dispatchEvent(new Event('input', { bubbles: true }));
      await sleep(200);
      const hint = root().querySelector('.pp-fb-row[data-id="T9"] .pp-reply .pa-q');
      check('the reply box grows with what is typed, every line showing, and says its keys once the placeholder is gone', [ta().clientHeight > h0, ta().scrollHeight <= ta().clientHeight + 1, hint ? hint.textContent.replace(/\s+/g, ' ').trim() : ''], [true, true, '⌘↵ sends · Esc']);
      ta().value = ''; ta().dispatchEvent(new Event('input', { bubbles: true }));
      root().querySelector('.pp-fb-row[data-id="T9"] [data-pp="replycancel"]').click();
      await sleep(100); }
    CB.prs.tab('prs');
    await until(() => tab() === 'prs' && !!$('.pa-ctx', pane));
    check(wide.label('PRs, Pull requests with open threads'), wide.cut(root()), []);
    {
      // an opened thread: its time stands clear of its ⋯
      CB.prs.tab('feedback');
      await until(() => tab() === 'feedback' && !!$('.pp-fb-row[data-open]', pane));
      const open = $('.pp-fb-row[data-open]', pane), ev = $('.tp-cr .tp-ev', open), more = $('.pa-more', open);
      const a = ev.getBoundingClientRect(), b = more.getBoundingClientRect();
      check('an opened thread\'s time is clear of its ⋯', [a.width > 0, b.width === 0 || a.right <= b.left + 1 || a.left >= b.right - 1 || a.bottom <= b.top || a.top >= b.bottom], [true, true]);
      const tx = $('.pp-fb-row:not([data-open]) .tp-tx', pane) || $('.pp-fb-row .tp-tx', pane);
      check('a thread row says its words whole where the row has room', tx.scrollWidth <= tx.clientWidth + 1 || wide.cut(root()).length === 0, true);
      // long titles: the list takes up to 760px for them; a long check name wraps inside the facts
      const LONG = 'PROJ-12: export links, with a streaming writer so a large report never sits whole in memory at once';
      ROWS[URLS.lib] = { ...ROWS[URLS.lib], title: LONG };
      ROWS[URLS.api] = { ...ROWS[URLS.api], title: LONG + ' (api)', checks: 'red', failing: [{ name: 'integration / the long matrix job name (ubuntu-latest, node 24, shard 3 of 12, with coverage)' }] };
      await CB.prs.refresh();
      CB.prs.tab('prs');
      await until(() => tab() === 'prs' && !CB.prs.busy() && [...pane.querySelectorAll('.pa-list .pp-pr')].some(r => /streaming writer/.test(r.textContent)));
      await sleep(200);
      const listW = Math.round($('.pa-list', pane).getBoundingClientRect().width);
      check('long titles: the list widens for them, up to 760px', [listW > 560, listW <= 761], [true, true]);
      const apiRow = [...pane.querySelectorAll('.pa-list .pp-pr')].find(r => /api#12/.test(r.textContent));
      (apiRow.querySelector('.tp-cr') || apiRow).click();
      await until(() => /api#12/.test(words($('.pa-detail .pp-branch', pane))));
      await sleep(200);
      const d = $('.pa-detail', pane).getBoundingClientRect();
      const off = [...pane.querySelectorAll('.pa-detail *')].filter(el => el.offsetParent && el.getBoundingClientRect().width > 0 && el.getBoundingClientRect().right > d.right + 1).map(el => String(el.className || el.tagName)).slice(0, 4);
      check('a long check name wraps inside the facts column', [/the long matrix job name/.test($('.pa-detail', pane).textContent), off], [true, []]);
      check(wide.label('PRs, long titles and a long check name'), wide.cut(root()), []);
    }
    CB.prs.tab('checks');
    await until(() => tab() === 'checks');
    check(wide.label('PRs, Checks'), wide.cut(root()), []);
    CB.prs.tab('merge');
    await until(() => tab() === 'merge');
    check(wide.label('PRs, Merge'), wide.cut(root()), []);
  }

  try {
    ROWS[URLS.api] = { draft: true, checks: 'red', reviewDecision: 'REVIEW_REQUIRED', failing: [{ name: 'lint' }] };
    ROWS[URLS.web] = { draft: true, reviewDecision: 'REVIEW_REQUIRED' };
    AHEAD = [{ name: 'api', worktree: SPACE + '/api', pr: URLS.api, branch: 'PROJ-12', upstream: 'origin/PROJ-12', ahead: 1, pushed: true, dirty: false, commits: [{ sha: 'a1b2c3d', subject: 'Retry the export' }] }];
    ACTIVE = 'prs';
    pane.classList.remove('hidden');
    CB.rpTabs.prs.show();
    await until(() => rows().length === 3 && rows()[1][2] === 'fail' && !!$('.pa-list .pa-note', pane));
    if (WIDE) { await wideRun(); return; }
    check('maximized for a ticket, it is the same pane: its tabs, Pull requests shown, no other screen', [[...pane.querySelectorAll('[data-pp-tab]')].map(words), tab(), pane.querySelectorAll('.ps-page, .ps-seg').length, CB.rp.maximized()],
      [['Pull requests3', 'Feedback', 'Checks1', 'Merge0 of 3'], 'prs', 0, true]);
    check('the rows are in merge order, numbered, each with its CI glyph and its one word; a draft\'s is no second Draft', rows(), [['lib#4', '1', 'ok', 'Approved'], ['api#12', '2', 'fail', '1 check failing'], ['web#30', '3', 'draft', '']]);
    check('Z6-23: a draft says Draft once, beside the number, whatever its right edge says', [...pane.querySelectorAll('.pa-list .pp-pr')].map(r => [r.dataset.state, [...r.querySelectorAll('.pp-d')].map(e => [words(e), !!e.closest('.tp-ev')]), words($('.tp-ev', r))]),
      [['open', [], 'Approved'], ['draft', [['Draft', false]], '1 check failing'], ['draft', [['Draft', false]], '']]);
    check('the commits not pushed show, and Push fix is the primary', [words($('.pa-list .pa-note', pane)), primary(), PRIMARIES['push-fix'].label(item)],
      ['api · 1 local commit on PROJ-12, not pushed', 'push-fix', 'Push fix to api#12']);
    await until(() => !!$('.pa-scale.pp-two', pane));
    const colW = sel => { const el = $(sel, pane); return el ? Math.round(el.getBoundingClientRect().width) : 0; };
    check('no open threads on the PR beside the rows: no threads column and no line saying so, the rows have the width and its facts sit beside them',
      [!!$('.pp-none', pane), !!$('.pa-ctx', pane), words($('.pa-detail .pp-branch', pane)), colW('.pa-list') > colW('.pa-detail'), /No review threads/.test(words($('.pa-detail', pane)))], [false, false, 'lib#4', true, true]);
    ROWS[URLS.lib] = { state: 'MERGED' };
    refresh();
    await until(() => !!$('.pa-list details[data-fold="gone"]', pane) && !CB.prs.busy());
    check('the PR beside the rows is the first in view, not one inside the closed Merged fold', [words($('.pa-list .pp-pr.sel .tp-id', pane)), $('.pa-list details[data-fold="gone"]', pane).open, words($('.pa-detail .pp-branch', pane))], ['api#12', false, 'api#12']);
    delete ROWS[URLS.lib];
    FB[URLS.lib] = [{ id: 'T1', kind: 'thread', url: URLS.lib + '#discussion_r1', author: 'dave', at: '2026-12-17T12:00:00Z', body: 'Please rename it.', rel: 'lib/export.go', path: 'export.go', line: 3, resolved: false, outdated: false },
      { id: 'T2', kind: 'thread', url: URLS.lib + '#discussion_r2', author: 'dave', at: '2026-12-17T12:01:00Z', body: 'Done.', rel: 'lib/export.go', path: 'export.go', line: 9, resolved: true, outdated: false },
      { id: 'R1', kind: 'review', url: URLS.lib + '#pullrequestreview-1', author: 'ci-bot', bot: true, at: '2026-12-17T12:02:00Z', body: ':yellow_circle: Database no change :unknown_code:\n\n| Level | Impact |\n|---|---|\n| low | none |', resolved: false, outdated: false }];
    refresh();
    await until(() => rows().length === 3 && !$('.pa-list details[data-fold="gone"]', pane) && !CB.prs.busy());
    CB.prs.tab('feedback');
    await until(() => tab() === 'feedback' && pane.querySelectorAll('.pp-fb-row').length >= 1 && !CB.prs.busy());
    const chips = () => [...pane.querySelectorAll('.pa-bar [data-pp-fc]')].map(words);
    { const stamps = [...pane.querySelectorAll('.pa-age, .pa-q')].filter(e => e.getClientRects().length && /\bread\b/.test(words(e))).map(words), send = $('.pp-sendall', pane);
      check('one read stamp per view, in the head; Send to agent is a button at the bar\'s right end, not a filter (Z6-24)',
        [stamps.length, !!$('.tp-head .pa-age', pane), !!send && send.classList.contains('tp-btn') && !send.classList.contains('pa-fc'), !!send && send === $('.pa-bar', pane).lastElementChild], [1, true, true, true]); }
    check('Feedback\'s badge is its Open count; its filter is one line under the tabs, drawn quieter than they are (no pill)',
      [words($('[data-pp-tab="feedback"]', pane)), chips(), getComputedStyle($('.pa-bar [data-pp-fc][aria-pressed="true"]', pane)).backgroundColor],
      ['Feedback1', ['Open1', 'Resolved1', 'Reviews1'], 'rgba(0, 0, 0, 0)']);
    $('.pp-fb-row[data-id="T1"] .tp-cr', pane).click();
    await until(() => !!$('.pp-fb-row[data-id="T1"][data-open]', pane));
    const t1 = $('.pp-fb-row[data-id="T1"]', pane), label = $('.pp-tri', t1) ? $('.pp-tri', t1).selectedOptions[0].textContent : '';
    check('an open thread states what it needs once, as the control that changes it; one Send above the list takes every open comment',
      [t1.querySelectorAll('.pp-tri').length, label !== '' && words(t1).split(label).length - 1 === Object.keys(prsutil.TRIAGE).filter(k => prsutil.TRIAGE[k].label === label).length, /^Send \d+ to agent…$/.test(words($('.pp-sendall', pane)))], [1, true, true]);
    $('.pa-bar [data-pp-fc="reviews"]', pane).click();
    await until(() => !!$('.pp-fb-row[data-id="R1"]', pane));
    check('a review\'s row says its first words plainly: the emoji as GitHub shows it, no code it has no character for, no table marks',
      words($('.pp-fb-row[data-id="R1"] .tp-tx', pane)), '🟡 Database no change');
    CB.prs.tab('prs');
    await until(() => tab() === 'prs' && !!$('.pa-ctx', pane));
    check('open threads on the PR beside the rows: three columns, the rows, its threads, its facts', [!!$('.pa-scale.pp-two', pane), pane.querySelectorAll('.pa-detail .pp-fb-row').length, words($('.pa-ctx .pp-branch', pane))], [false, 1, 'lib#4']);
    FB[URLS.lib] = [];
    await CB.prs.refresh();
    await until(() => !!$('.pa-scale.pp-two', pane) && !CB.prs.busy());
    const pushing = PRIMARIES['push-fix'].run(item);
    await until(() => !!asked());
    check('r18j: Push fix asks first, listing each repo\'s commits, nothing pushed yet, the keyboard on Cancel',
      [words(asked().querySelector('.cf-title')), asked().querySelector('.cf-text').textContent, posts('/api/tickets/push').length, document.activeElement === asked().querySelector('.cf-cancel')],
      ['Push api to GitHub?', 'api · 1 commit\na1b2c3d Retry the export\n\nCI runs again; the reviewers see the new commits.', 0, true]);
    await yes();
    await pushing;
    await until(() => !$('.pa-list .pa-note', pane));
    check('Push fix pushes the repo, and the note goes', [posts('/api/tickets/push'), primary()], [[{ key: KEY, repos: ['api'] }], '']);

    check('the pane\'s ⋯ marks every draft ready, copies the PR list and opens them all', [!!menu('Mark 2 drafts ready for review…'), !!menu('Open all 3 on GitHub'), CB.prs.menu().length >= 4], [true, true, true]);
    menu('Mark 2 drafts ready for review…').action();
    await until(() => $('.modal.cf-dialog'));
    check('Ready for review asks once for every draft', [words($('.modal.cf-dialog h2')), words($('.modal.cf-dialog .cf-text'))],
      ['Mark 2 drafts ready for review?', 'GitHub notifies the reviewers of api#12, web#30. Jira moves to code review once all are ready.']);
    $('.modal.cf-dialog .ok').click();
    await until(() => posts('/api/prs/ready').length === 2);
    check('then marks each ready, in merge order', posts('/api/prs/ready'), [{ ws: SPACE, repo: 'acme/api', number: 12 }, { ws: SPACE, repo: 'acme/web', number: 30 }]);

    ROWS[URLS.api] = { checks: 'red', failing: [{ name: 'lint' }] };
    ROWS[URLS.web] = {};
    check('one red CI keeps Merge from the primary', [await (async () => { refresh(); await until(() => rows()[1] && rows()[1][3] !== 'Draft' && !CB.prs.busy()); return primary(); })()], ['']);
    ROWS[URLS.api] = {};
    refresh();
    await until(() => primary() === 'merge-run');
    check('all approved and green: Merge 3 in order is the primary', [PRIMARIES['merge-run'].label(item), PRIMARIES['merge-run'].consequence(item)],
      ['Merge 3 in order', 'Merges lib#4, api#12, web#30 one at a time on GitHub, waiting for each next PR\'s CI; stops on a failure']);

    CB.prs.tab('merge');
    await until(() => tab() === 'merge' && acts().length);
    check('the Merge tab has Merge 3 in order beside its sentence, a grey button, not the orange one', [acts(), $('.ps-acts button', pane).className], [['Merge 3 in order'], 'btn']);
    // one merged already (N-S3): the header's primary and the tab's button count the PRs left, alike
    ROWS[URLS.lib] = { state: 'MERGED' };
    refresh();
    await until(() => acts()[0] === 'Merge 2 in order' && !CB.prs.busy());
    check('one of three merged: the header primary and the Merge tab both say Merge 2 in order', [PRIMARIES['merge-run'].label(item), acts()], ['Merge 2 in order', ['Merge 2 in order']]);
    delete ROWS[URLS.lib];
    refresh();
    await until(() => acts()[0] === 'Merge 3 in order' && !CB.prs.busy());
    const lead = () => words($('.ps-head .ps-dim', pane)), titles = () => [...pane.querySelectorAll('.ps-row:not(.ps-step) .ps-title')].map(words);
    check('the title every PR carries is said once over the Merge rows, not on each', [words($('.ps-shared', pane)), titles()], ['PROJ-12: export links', ['', '', '']]);
    ROWS[URLS.web] = { checks: '' };
    await CB.prs.refresh();
    await until(() => /no checks|where there is any/.test(lead()));
    check('a PR approved with no checks at all can merge, as on Home\'s ladder: Merge stays and the sentence says so', [acts(), lead(), mrows()[2]],
      [['Merge 3 in order'], 'all 3 approved · CI green where there is any · Merge 3 in order is yours to press', ['web#30', 'No checks', 'Approved']]);
    CB.motion.reduced(false);
    ROWS[URLS.lib] = { state: 'MERGED' };
    await CB.prs.refresh();
    await until(() => !CB.prs.busy() && /Merged/.test(mrows()[0][2]));
    CB.motion.reduced(null);
    {
      // MO-panes-7: the row that became merged cross-fades its chip and lets its CI cell go as a ghost
      const lib = $('.ps-row[data-url="' + URLS.lib + '"]', pane), anims = [...lib.querySelectorAll('.ps-chip, .ps-ci')].flatMap(e => e.getAnimations());
      check('a row that becomes merged: its chip is Merged at once and cross-fades, its CI cell leaves as a ghost no one can reach',
        [lib.querySelector('.ps-chip').textContent, lib.querySelector('.ps-chip').getAnimations().length >= 1, !!lib.querySelector('.ps-ci[inert][aria-hidden="true"]')], ['Merged', true, true]);
      anims.forEach(a => a.finish());
      await sleep(0);
    }
    check('a merged PR\'s row has no CI cell; a PR with no checks reads No checks; the others the checks\' glyph, then CI',
      [[...pane.querySelectorAll('.ps-row:not(.ps-step)')].map(r => (r.querySelector('.ps-ci') || {}).textContent || ''), (q => (q ? q.dataset.st : ''))($('.ps-row[data-url="' + URLS.api + '"] .ps-ci .pa-g', pane))], [['', 'CI', 'No checks'], 'ok']);
    delete ROWS[URLS.lib];
    ROWS[URLS.web] = { title: 'PROJ-12: the button of its own', reviewDecision: 'REVIEW_REQUIRED' };
    await CB.prs.refresh();
    await until(() => !acts().length);
    check('a PR that cannot merge yet: no Merge, the sentence names it and why, and each row says its own title',
      [acts(), lead(), !!$('.ps-shared', pane), titles(), $('.ps-row[data-url="' + URLS.web + '"] .ps-title', pane).title],
      [[], 'Merge in order waits on web#30: not approved yet', false, ['PROJ-12: export links', 'PROJ-12: export links', 'PROJ-12: the button of its own'], 'Waits: not approved yet']);
    check('its one word says what holds it, never a bare Open', mrows()[2], ['web#30', 'CI', 'Not approved yet']);
    ROWS[URLS.web] = { title: 'PROJ-12: the button of its own', reviewDecision: 'CHANGES_REQUESTED' };
    await CB.prs.refresh();
    await until(() => mrows()[2][2] === 'Changes requested');
    check('changes requested: the row and the sentence both say so', [mrows()[2], lead(), $('.ps-row[data-url="' + URLS.web + '"] .ps-chip', pane).dataset.tone],
      [['web#30', 'CI', 'Changes requested'], 'Merge in order waits on web#30: changes requested', 'bad']);
    // the server's own answer (the inbox Home's ladder reads) wins over the pane's rule, either way
    const todayWas = CB.today;
    CB.today = { ...(todayWas || {}), inbox: () => ({ mine: [{ url: URLS.web, reasons: [{ code: 'ready-to-merge' }] }] }) };
    await CB.prs.refresh();
    await until(() => acts().length === 1);
    check('the inbox says ready to merge where the pane\'s own rule would not: Merge is offered, as on Home', [acts(), mrows()[2]], [['Merge 3 in order'], ['web#30', 'CI', 'Ready']]);
    ROWS[URLS.web] = { title: 'PROJ-12: the button of its own', reviewDecision: 'APPROVED' };
    CB.today = { ...(todayWas || {}), inbox: () => ({ mine: [{ url: URLS.web, reasons: [{ code: 'checks-red' }] }] }) };
    await CB.prs.refresh();
    await until(() => !acts().length);
    check('the inbox says what holds a PR the pane\'s own rule would pass: no Merge, and the reason is the server\'s', [acts(), lead(), mrows()[2]],
      [[], 'Merge in order waits on web#30: checks red', ['web#30', 'CI', 'Checks red']]);
    CB.today = todayWas;
    ROWS[URLS.web] = {};
    await CB.prs.refresh();
    await until(() => acts().length === 1 && !!$('.ps-shared', pane));
    ROWS[URLS.api] = { checks: 'running' };
    // r18h: one click on Merge in order opens the question and posts nothing; Cancel merges nothing
    $('[data-ps="merge-start"]', pane).click();
    await until(() => !!asked());
    await sleep(100);
    check('r18h: one click on Merge in order asks first: the PRs in merge order, that it cannot be undone, Merge 3, the keyboard on Cancel; nothing posted',
      [words(asked().querySelector('.cf-title')), words(asked().querySelector('.cf-ok')), document.activeElement === asked().querySelector('.cf-cancel'), posts('/api/tickets/merge').length],
      ['Merge 3 PRs on GitHub?', 'Merge 3', true, 0]);
    check('r18h: the question lists each PR by repo and number, in merge order, then says it cannot be undone',
      [/^1\. lib #4\b/.test(asked().querySelector('.cf-text').textContent), /\n2\. api #12\b/.test(asked().querySelector('.cf-text').textContent), /\n3\. web #30\b/.test(asked().querySelector('.cf-text').textContent), /This can't be undone\.$/.test(asked().querySelector('.cf-text').textContent)],
      [true, true, true, true]);
    asked().querySelector('.cf-cancel').click();
    await until(() => !asked());
    await sleep(100);
    check('r18h: Cancel merges nothing', posts('/api/tickets/merge').length, 0);
    $('[data-ps="merge-start"]', pane).click();
    await yes();
    await until(() => posts('/api/tickets/merge').length === 1 && acts()[0] === 'Pause after this PR');
    check('running, Pause after this PR sits beside the sentence, which says where the run is', [acts(), /^Merging 2 of 3 · started /.test(words($('.ps-head .ps-dim', pane))), PRIMARIES['merge-run'].label(item)], [['Pause after this PR'], true, 'Pause after this PR']);
    $('[data-ps="merge-pause"]', pane).click();
    await until(() => acts()[0] === 'Resume');
    check('paused, Resume takes its place', [posts('/api/tickets/merge/pause'), acts(), /^Paused at 2 of 3/.test(words($('.ps-head .ps-dim', pane))), PRIMARIES['merge-run'].label(item)], [[{ key: KEY, on: true }], ['Resume'], true, 'Resume merge']);
    ROWS[URLS.api] = { checks: 'red', failing: [{ name: 'test' }] };
    $('[data-ps="merge-resume"]', pane).click();
    await yes();
    await until(() => posts('/api/tickets/merge/pause').length === 2);
    await until(() => !!$('.ps-note.ps-bad', pane));
    check('the server run merges lib, then stops on api\'s CI failure', [posts('/api/tickets/merge'), posts('/run/merged'), words($('.ps-note.ps-bad', pane)), tab()],
      [[{ key: KEY, order: [URLS.lib, URLS.api, URLS.web], method: 'squash' }], ['acme/lib#4'], 'Stopped: CI failed on acme/api#12 (test). Try again merges from that PR on.', 'merge']);
    check('the rows say what the run did; merged is the chip\'s alone (Z6-23: never "merged … Merged")', [[...pane.querySelectorAll('.ps-row:not(.ps-step) .ps-title')].map(words), mrows()[0][2]], [['', 'CI failed on acme/api#12 (test)', 'queued'], 'Merged']);
    check('stopped, Retry and Send to the agent sit beside the sentence; the Jira move and Clean up are the last steps of the list, greyed, Clean up not offered yet',
      [acts(), steps(), !!$('[data-ps="clean"]', pane)], [['Try again', 'Send to the agent'], [['Jira', 'wait'], ['Clean up', 'wait']], false]);
    check('the primary turns to Merge again', PRIMARIES['merge-run'].label(item), 'Merge again');
    $('[data-ps="merge-send"]', pane).click();
    await until(() => posts('/api/tickets/merge/send').length === 1);
    check('Send to the agent asks the server to message the agent', posts('/api/tickets/merge/send'), [{ key: KEY }]);

    // Retry in the pane, api's CI running again: the server is asked again and the row waits on CI
    ROWS[URLS.api] = { checks: 'running' };
    $('[data-ps="merge-retry"]', pane).click();
    await yes();
    await until(() => posts('/api/tickets/merge/retry').length === 1 && acts()[0] === 'Pause after this PR');
    check('Retry beside the sentence asks the server to merge again from that PR: the stop note goes, the row is merging again, Pause is back',
      [posts('/api/tickets/merge/retry'), !!$('.ps-note.ps-bad', pane), [...pane.querySelectorAll('.ps-row:not(.ps-step) .ps-title')].map(words), acts(), PRIMARIES['merge-run'].label(item)],
      [[{ key: KEY }], false, ['', 'merging…', 'queued'], ['Pause after this PR'], 'Pause after this PR']);
    // its CI fails again: stopped again, Retry offered again
    $('[data-ps="merge-pause"]', pane).click();
    await until(() => acts()[0] === 'Resume');
    ROWS[URLS.api] = { checks: 'red', failing: [{ name: 'test' }] };
    $('[data-ps="merge-resume"]', pane).click();
    await yes();
    await until(() => !!$('.ps-note.ps-bad', pane) && acts()[0] === 'Try again');
    check('failing again, it stops again with Try again', [acts()[0], PRIMARIES['merge-run'].label(item)], ['Try again', 'Merge again']);

    // MO-flows-9: the run goes on: a row's words cross-fade, the live dot comes in and goes by its
    // width, and the run's line cross-fades its words and counts on; under reduced motion nothing moves
    {
      const row = u => $('.ps-row[data-url="' + u + '"]', pane), part = sel => $('.ps-head ' + sel, pane);
      // ms is the durations of el's eases; a dot's pulse (a CSS animation, shell.css's st-pulse) is no ease
      const ms = el => (el ? el.getAnimations().filter(a => !(a instanceof CSSAnimation)).map(a => Math.round(a.effect.getTiming().duration)).sort((x, y) => x - y) : 'not on the page');
      const finish = () => { for (const a of pane.getAnimations({ subtree: true })) if (a.effect.getTiming().iterations !== Infinity) a.finish(); };
      // the run as it stopped on api, put back once these cases are done
      const runWas = JSON.parse(JSON.stringify(RUN)), postsWas = POSTS.length, rowsWas = JSON.parse(JSON.stringify(ROWS));
      ROWS[URLS.api] = { checks: 'running' };
      $('[data-ps="merge-retry"]', pane).click();
      await yes();
      await until(() => acts()[0] === 'Pause after this PR');
      $('[data-ps="merge-pause"]', pane).click();
      await until(() => acts()[0] === 'Resume');
      check('MO-flows-9: paused at api: the run\'s line in its parts, the count in tabular figures', [words(part('.ps-sum')), words(part('.ps-n')), getComputedStyle(part('.ps-n')).fontVariantNumeric, !!$('.ps-live', row(URLS.api))],
        ['Paused at', '2 of 3', 'normal', true]);
      CB.motion.reduced(false);
      ROWS[URLS.api] = {};
      ROWS[URLS.web] = { checks: 'running' };
      $('[data-ps="merge-resume"]', pane).click();
      await yes();
      await until(() => acts()[0] === 'Pause after this PR' && words(part('.ps-n')) === '3 of 3');
      const apiDot = $('.ps-live[inert]', row(URLS.api)), webDot = $('.ps-live:not([inert])', row(URLS.web));
      check('MO-flows-9: resumed: api merged and web merging; their words are the new ones at once and cross-fade over --motion-fade',
        [[...pane.querySelectorAll('.ps-row:not(.ps-step) .ps-title')].map(e => e.textContent), ms($('.ps-title', row(URLS.api))), ms($('.ps-title', row(URLS.web))), ms($('.ps-title', row(URLS.lib)))],
        [['', '', 'merging…'], [100], [100], []]);
      check('MO-flows-9: api\'s live dot leaves as a ghost by its width, web\'s comes in by its width',
        [!!apiDot && apiDot.getAttribute('aria-hidden'), ms(apiDot), apiDot && apiDot.getAnimations().map(a => a.effect.getKeyframes()[1].width).filter(Boolean), ms(webDot).filter(t => t < 1000), webDot && webDot.getAnimations().map(a => a.effect.getKeyframes()[0].width).filter(Boolean)],
        ['true', [120, 170], ['0px'], [120, 170], ['0px']]);
      check('MO-flows-9: the run\'s line: Paused at becomes Merging, 2 of 3 counts to 3 of 3 in tabular figures, and Pause\'s words come after, each cross-fading on its own',
        [words(part('.ps-sum')), ms(part('.ps-sum')), words(part('.ps-n')), ms(part('.ps-n')), getComputedStyle(part('.ps-n')).fontVariantNumeric, /; Pause stops after the current PR$/.test(part('.ps-rest').textContent), ms(part('.ps-rest'))],
        ['Merging', [100], '3 of 3', [100], 'tabular-nums', true, [100]]);
      finish();
      await sleep(20);
      check('MO-flows-9: once it ends, no ghost dot is left', pane.querySelectorAll('.ps-live[inert]').length, 0);
      CB.motion.reduced(null);
      $('[data-ps="merge-pause"]', pane).click();
      await until(() => acts()[0] === 'Resume');
      check('MO-flows-9: under reduced motion the run\'s line changes with nothing moving', [words(part('.ps-sum')), pane.getAnimations({ subtree: true }).filter(a => !(a instanceof CSSAnimation) && a.effect.getTiming().iterations !== Infinity).length], ['Paused at', 0]);
      RUN = runWas;
      POSTS.length = postsWas;
      for (const u of Object.keys(ROWS)) delete ROWS[u];
      Object.assign(ROWS, rowsWas);
      await CB.prs.refresh();
      await until(() => acts()[0] === 'Try again');
    }

    ROWS[URLS.api] = {};
    const retrying = PRIMARIES['merge-run'].run(item);
    await yes();
    await retrying;
    await until(() => RUN.done && primary() === '');
    check('Retry goes on from api once green, and the run ends done', [posts('/api/tickets/merge/retry'), posts('/run/merged'), primary(), posts('/api/github/pr/merge')],
      [[{ key: KEY }, { key: KEY }], ['acme/lib#4', 'acme/api#12', 'acme/web#30'], '', []]);

    for (const u of Object.values(URLS)) ROWS[u] = { state: 'MERGED' };
    refresh();
    await until(() => ($('.ps-head', pane) || { dataset: {} }).dataset.merge === 'done');
    check('all merged: the tab reads Merged, its head says so, no merge action is left and Clean up… is the step offered',
      [words($('[data-pp-tab="merge"]', pane)), words($('.ps-head b', pane)), acts(), steps().map(x => x[1]).slice(-1), words($('[data-ps="clean"]', pane))], ['Merged', 'All 3 merged', [], ['next'], 'Clean up…']);

    const feature = wbprofile.feature, data = CB.dash.data;
    wbprofile.feature = f => (f === 'github' ? false : feature(f));
    CB.dash.data = () => ({ ...data(), tickets: data().tickets.map(t => ({ ...t, repos: [
      { name: 'lib', pr: { url: URLS.lib, state: 'MERGED', ci: 'green' } }, { name: 'api', pr: { url: URLS.api, state: 'OPEN', ci: 'red' } }, { name: 'web', pr: { url: URLS.web, state: 'OPEN', ci: 'running' } }] })) });
    for (const u of Object.values(URLS)) ROWS[u] = { title: 'from GitHub' };
    CB.prs.tab('prs');
    await until(() => tab() === 'prs' && rows().length === 3);
    check('GitHub off: the rows fall back to the ledger\'s state and CI (the merged one folded after the open ones), and there is no Feedback tab', [rows().map(r => [r[0], r[2]]), !!$('[data-pp-tab="feedback"]', pane)], [[['api#12', 'fail'], ['web#30', 'run'], ['lib#4', 'ok']], false]);
    CB.prs.tab('merge');
    await until(() => tab() === 'merge');
    check('GitHub off: Merge keeps the saved run\'s order, its CI from the ledger', [...pane.querySelectorAll('.ps-row:not(.ps-step)')].map(r => [words($('.ps-ref', r)), (g => (g ? g.dataset.st : ''))(r.querySelector('.ps-ci .pa-g'))]), [['lib#4', ''], ['api#12', 'fail'], ['web#30', 'run']]);
    wbprofile.feature = feature;
    CB.dash.data = data;
    CB.prs.tab('prs');
    await until(() => tab() === 'prs' && pane.querySelectorAll('.pa-list .pa-row').length > 1, 3000);
    {
      const stops = () => [...pane.querySelectorAll('.pa-list .pa-row')].filter(r => r.offsetParent).map(r => (r.querySelector('.tp-cr') || r).tabIndex);
      await sleep(50);
      const before = stops();
      const first = pane.querySelector('.pa-list .pa-row .tp-cr');
      first.focus();
      first.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
      await sleep(50);
      check('the PR list is one Tab stop, and the arrows move it', [before.filter(t => t === 0).length, before.length > 1, stops().indexOf(0), stops().filter(t => t === 0).length], [1, true, 1, 1]);
      document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }));
      await sleep(50);
    }
    // ---- D-21: another ticket's space whose run stopped says so on the page and in the header, read on
    // the workspace event alone (the pane not shown again), and with the pane closed
    const stoppedSpace = (key, path, refs) => {
      const urls = refs.map(r => PR(r));
      SPACES[path] = { workspace: path, kind: 'ticket', key, title: 'Retry links', session: '', recorded: urls.map(url => ({ repo: url.split('/')[4], url })), prs: urls };
      RUNS[key] = { key, method: 'squash', paused: false, done: false, started: '2026-12-17T14:02:00Z', failed: { url: urls[1], reason: `CI failed on acme/${refs[1].replace('/pull/', '#')} (test)` },
        steps: [{ url: urls[0], state: 'merged' }, { url: urls[1], state: 'failed', detail: `CI failed on acme/${refs[1].replace('/pull/', '#')} (test)` }] };
      for (const u of urls) ROWS[u] = {};
      return { path, key };
    };
    const two = stoppedSpace('PROJ-13', '/ws/PROJ-13', ['lib/pull/3', 'api/pull/41']);
    CB.prs.tab('merge');
    WS = two.path;
    CB.emit('workspace', { path: two.path });
    await until(() => !!$('.ps-note.ps-bad', pane) && acts().length === 2);
    check('a workspace opened onto a stopped run says so without reopening the pane',
      [words($('.ps-note.ps-bad', pane)), acts(), /^Stopped at 2 of 2/.test(words($('.ps-head .ps-dim', pane))), PRIMARIES['merge-run'].label(two)],
      ['Stopped: CI failed on acme/api#41 (test). Try again merges from that PR on.', ['Try again', 'Send to the agent'], true, 'Merge again']);
    const three = stoppedSpace('PROJ-15', '/ws/PROJ-15', ['lib/pull/5', 'web/pull/52']);
    ACTIVE = 'plan';
    WS = three.path;
    CB.emit('workspace', { path: three.path });
    await until(() => GETS.includes('/api/tickets/merge?key=PROJ-15') && PRIMARIES['merge-run'].applies(three));
    check('with the PRs pane closed the run is read all the same, and the header primary says Merge again',
      [GETS.filter(g => g === '/api/tickets/merge?key=PROJ-15').length >= 1, PRIMARIES['merge-run'].label(three)], [true, 'Merge again']);
    const before = GETS.length;
    CB.emit('asks', {});
    CB.emit('asks', {});
    await sleep(50);
    check('an ask changing reads the run again at most once a poll', GETS.slice(before).filter(g => g.startsWith('/api/tickets/merge?')).length, 0);
    ACTIVE = 'prs';
    WS = SPACE;
    CB.emit('workspace', { path: SPACE });
    await sleep(50);

    {
      // perf #8: a workspace's PRs and its pushes are read first as the server kept them (stale=1),
      // and where the server says that answer is stale, once more as read anew; what shows is the new
      const four = stoppedSpace('PROJ-16', '/ws/PROJ-16', ['lib/pull/7', 'web/pull/71']);
      delete RUNS['PROJ-16'];
      STALE.prs = true;
      STALE.ahead = [{ name: 'api', worktree: '/ws/PROJ-16/api', branch: 'PROJ-16', ahead: 3, pushed: true, dirty: false, pr: PR('api/pull/9') }];
      const from = GETS.length, reads = p => GETS.slice(from).filter(g => g.startsWith(p)).map(g => new URL(g, 'http://wb.test').searchParams.get('stale') || '');
      ACTIVE = 'prs';
      WS = four.path;
      CB.emit('workspace', { path: four.path });
      await sleep(50);
      CB.rpTabs.prs.show(); // the tab showing reads them
      await until(() => reads('/api/prs?').length >= 2 && reads('/api/workspace/ahead?').length >= 2 && !CB.prs.busy());
      await sleep(100);
      check('perf #8: the PRs and the pushes are read as kept (stale=1), then again where that answer was stale; the new answers show',
        [reads('/api/prs?'), reads('/api/workspace/ahead?'), pane.textContent.includes('kept title'), PRIMARIES['push-fix'].applies(four)], [['1', ''], ['1', ''], false, false]);
      STALE.prs = false;
      STALE.ahead = null;
      WS = SPACE;
      CB.emit('workspace', { path: SPACE });
      await sleep(50);
    }

    check('the page threw no error', ERRORS, []);
  } catch (err) {
    OUT.error = String((err && err.stack) || err);
  } finally {
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    $('#out').textContent = JSON.stringify(OUT);
  }
})();
