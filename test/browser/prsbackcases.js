'use strict';
// prsbackcases.js: the browser test of prs-back, run in prsback.html (run.mjs). The PRs button is
// there in a ticket's space with no PRs yet (the button that seemed lost: it showed only once the
// server listed PRs, and a ticket's PRs GitHub alone knows were only searched for with the pane
// shown); its pane says "No PRs yet" with its one next step, Search GitHub, which lists the PRs found;
// the button's dot and tooltip say how they stand at a glance (failing red, changes requested orange,
// all approved and green green). The Comments pane lists the PR reviewers' threads beside ours with
// GitHub's mark and the reviewer, by the round that sent them (a round of PR feedback, Send to agent
// in the PRs pane) or under "On GitHub", open or resolved as GitHub has them, with All | Ours |
// GitHub; Reply on GitHub posts after a 5s hold its toast's Undo takes back, and Resolve and Unresolve
// go to the routes the Feedback tab's do. With #shots it holds at each screenshot (window.SHOT). It
// writes {cases: [{label, ok, got, want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(50); } return true; }
  const q = (s, root = document) => root.querySelector(s);
  const qa = (s, root = document) => [...root.querySelectorAll(s)];
  const words = el => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
  // shot holds the page for shots.mjs (#shots) to take the state named, clipped to sel
  const shot = (name, sel) => (location.hash === '#shots' ? new Promise(go => { window.SHOT = { name, sel, go }; }) : Promise.resolve());
  const btn = () => q('.vstrip [data-rtool="prs"]');
  const btnShown = () => !!btn() && !btn().classList.contains('hidden') && !!btn().offsetParent;
  const tip = () => (btn() ? btn().dataset.tip || '' : '');
  const tone = () => (btn() ? btn().dataset.prTone || '' : '');
  const pp = () => q('#rpPRs');
  const cm = () => q('.cm-pane');
  // a row that leaves goes as a ghost that closes (pane.js redraw, motion.js leave): it is no row of the list
  const row = id => q(`.cm-pane .pa-cr[data-id="${id}"]:not(.mo-ghost)`);
  const folds = () => qa('.cm-pane .pa-rf').map(f => [words(f.querySelector(':scope > summary > b')), qa('.pa-cr:not(.mo-ghost)', f).map(r => r.dataset.id)]);
  const chips = () => qa('.cm-pane .pa-bar [data-cm-src]').map(c => [words(c.firstChild), words(c.querySelector('em')), c.getAttribute('aria-pressed')]);
  const tab = id => q(`.cm-pane [data-cm-tab="${id}"]`);
  const posted = route => POSTS.filter(([k]) => k === route).map(([, b]) => b);
  const toastWith = text => qa('#toast > .nb:not(.mo-ghost)').find(t => words(t).includes(text));
  const field = () => q('.cm-pane [data-pa="reply-field"]');
  // colourOf is a colour token as the page computes it
  const colourOf = v => { const d = document.createElement('i'); d.style.background = `var(${v})`; document.body.append(d); const c = getComputedStyle(d).backgroundColor; d.remove(); return c; };
  // label is a button's own words, its key hint left out; reply a GitHub reply's author and words
  const label = b => [...b.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent).join('').trim();
  const reply = r => [words(q('.pa-avn', r)), words(q('.cm-ghrb', r))];
  const cmdEnter = el => el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true, cancelable: true }));
  addEventListener('DOMContentLoaded', async () => {
    try {
      const { SPACE, API, WEB } = PRSB;
      await until(() => READY && S.pid === 'acme-12' && !!CB.reviews.state(SPACE));

      // ---- the button that seemed lost: a ticket's space with no PRs yet still has it
      await until(btnShown, 8000, 'the PRs button shows in a ticket\'s space with no PRs yet');
      check('a ticket\'s space with no PRs yet has its PRs button, saying none yet, no dot', [btnShown(), tip(), tone()], [true, 'PRs: none yet', '']);
      await shot('1-strip-no-prs', '#rstrip');
      btn().click();
      await until(() => pp() && q('.pa-empty', pp()));
      check('its pane: "No PRs yet", what shows there, and the one next step', [words(q('.pa-empty .eh', pp())), qa('.pa-empty .tr', pp()).length, qa('.pa-empty .tp-btns button', pp()).map(words)],
        ['No PRs yet', 1, ['Search GitHub']]);
      await until(() => CALLS.some(c => c.startsWith('GET /api/prs/workspace') && c.includes('find=1')), 5000, 'the pane searches GitHub as it shows');
      await until(() => /Searched GitHub/.test(words(q('.pa-empty .tnote', pp()))), 5000, 'it says when it searched');
      check('as it showed it searched GitHub for the ticket\'s PRs, and says when', words(q('.pa-empty .tnote', pp())), 'Searched GitHub now');
      await shot('2-pane-no-prs', '#rpanel');

      // ---- Search GitHub finds them; the button says how they stand at a glance
      PRSB.found = [API, WEB];
      q('.pa-empty [data-pp="find"]', pp()).click();
      await until(() => qa('.pp-pr', pp()).length === 2, 8000, 'Search GitHub lists the PRs found');
      await until(() => tone() === 'fail', 8000, 'the dot turns red for the failing check');
      check('at a glance: a check failing is red, changes requested counted too', [tone(), tip()], ['fail', 'PRs: 2 · 1 failing · 1 needs you']);
      check('the dot is the app\'s failing colour', getComputedStyle(btn(), '::after').backgroundColor, colourOf('--fail'));
      await shot('3-strip-failing', '#rstrip');
      PRSB.status[API] = { ...PRSB.status[API], checks: 'green', failing: [] };
      CB.prs.refresh();
      await until(() => tone() === 'you', 8000, 'green again: changes requested is orange');
      check('checks green, changes still requested: orange, "needs you"', [tone(), tip(), getComputedStyle(btn(), '::after').backgroundColor], ['you', 'PRs: 2 · 1 needs you', colourOf('--you')]);
      PRSB.status[WEB] = { ...PRSB.status[WEB], reviewDecision: 'APPROVED' };
      PRSB.status[API] = { ...PRSB.status[API], reviewDecision: 'APPROVED' };
      CB.prs.refresh();
      await until(() => tone() === 'done', 8000, 'all approved and green: green');
      check('every PR approved, green and no draft: green, "all ready to merge"', [tone(), tip(), getComputedStyle(btn(), '::after').backgroundColor], ['done', 'PRs: 2 · all ready to merge', colourOf('--done')]);
      PRSB.status[API] = { ...PRSB.status[API], reviewDecision: 'REVIEW_REQUIRED' };
      CB.prs.refresh();
      await until(() => tone() === '', 8000, 'waiting on a review: neutral');
      check('a PR waiting on its review: no dot, the CI count as before', [tone(), tip()], ['', 'PRs: 2 · CI 2/2']);

      // Z6-23: a draft says Draft once, beside its number, the right edge left to CI
      const prRows = () => qa('.pp-pr', pp()).map(r => [words(q('.tp-id', r)), qa('.pp-d', r).map(e => [words(e), !!e.closest('.tp-ev')]), words(q('.tp-ev', r))]);
      PRSB.status[API] = { ...PRSB.status[API], draft: true };
      PRSB.status[WEB] = { ...PRSB.status[WEB], draft: true, checks: 'running' };
      CB.prs.refresh();
      await until(() => qa('.pp-pr[data-state="draft"]', pp()).length === 2, 8000, 'both PRs read as drafts');
      check('Z6-23: each draft says Draft once, beside its number; CI keeps the right edge', prRows(), [['api#41', [['Draft', false]], ''], ['web#58', [['Draft', false]], 'CI running']]);
      if (!window.WIDE) await HEADFRAMES.run(check, pp(), 'PRs');
      await shot('3b-prs-draft-once', '#rpanel');
      PRSB.status[API] = { ...PRSB.status[API], draft: false };
      PRSB.status[WEB] = { ...PRSB.status[WEB], draft: false, checks: 'green' };
      CB.prs.refresh();
      await until(() => !q('.pp-pr[data-state="draft"]', pp()), 8000, 'the drafts ready again');

      // ---- Comments: the reviewers' threads beside ours, by round, with All | Ours | GitHub
      CB.panes.show('comments', 'test');
      await until(() => tab('open'), 8000, 'the Comments pane shows');
      tab('open').click();
      await until(() => row('gh:R1'), 8000, 'the reviewers\' threads show in Comments');
      check('Open: those no round sent under "On GitHub" at the top, round 1 with the thread it sent beside our comment',
        folds(), [['On GitHub', ['gh:T3', 'gh:R1']], ['Round 1', ['gh:T1', 'o1']]]);
      check('mine and a bot\'s report no round sent are not listed', [row('gh:M1'), row('gh:B1')], [null, null]);
      check('a GitHub row: GitHub\'s mark and the reviewer', [!!q('.pa-av-gh svg', row('gh:T1')), words(q('.pa-av-gh', row('gh:T1'))), words(q('.pa-pl', row('gh:R1')))], [true, 'dana', 'api#41']);
      check('All | Ours | GitHub, with their counts', chips(), [['All', '6', 'true'], ['Ours', '2', 'false'], ['GitHub', '4', 'false']]);
      await shot('4-comments-all', '#rpanel');
      q('.cm-pane [data-cm-src="github"]').click();
      await until(() => !row('o1'));
      check('GitHub: the reviewers\' threads alone, still by round', folds(), [['On GitHub', ['gh:T3', 'gh:R1']], ['Round 1', ['gh:T1']]]);
      q('.cm-pane [data-cm-src="ours"]').click();
      await until(() => !row('gh:T1'));
      check('Ours: the review\'s own alone', folds(), [['Round 1', ['o1']]]);
      q('.cm-pane [data-cm-src="all"]').click();
      await until(() => row('gh:T1'));
      tab('resolved').click();
      await until(() => row('gh:T2'));
      check('Resolved: the thread resolved on GitHub', [folds(), words(q('.tp-ev', row('gh:T2')))], [[['On GitHub', ['gh:T2']]], 'resolved']);
      tab('open').click();
      await until(() => row('gh:T1'));

      // a thread open: where it is, its words and replies, its actions, Open on GitHub a link to it
      q('.tp-cr', row('gh:T1')).click();
      await until(() => q('.tp-crx .tp-btns', row('gh:T1')));
      const open = row('gh:T1');
      check('open: its PR and line, its words, the replies, Reply on GitHub, Resolve, Open on GitHub', [words(q('.cm-ghw .pa-q', open)).replace(/ · [^·]+$/, ''), words(q('.cm-words', open) || q('.tp-crx', open)).includes('Close the file before you return'),
        qa('.cm-ghr', open).map(reply), qa('.tp-btns > *', open).map(label), q('[data-cm-gh="open"]', open).getAttribute('href')],
      ['api#41 · api/store.go:12', true, [['jo', 'Will do']], ['Reply on GitHub', 'Resolve', 'Open on GitHub'], `${API}#discussion_T1`]);
      await shot('5-comments-thread-open', '#rpanel');

      // Reply on GitHub: one click, held 5s with Undo; Undo keeps the words; then it posts
      check('a reply is a hold: it waits 5s before it posts', notifyutil.LIFE.hold, 5000);
      notifyutil.LIFE.hold = location.hash === '#shots' ? 30000 : 600;
      q('[data-cm="reply"]', open).click();
      await until(() => field());
      field().value = 'Closed it in the defer';
      cmdEnter(field());
      await until(() => toastWith('Posting your reply on api#41') && q('.cm-ghbusy', row('gh:T1')), 3000, 'the hold\'s toast, the thread busy');
      const replyRec = CB.notify._store().all().filter(r => r.kind === 'hold' && /^Posting your reply/.test(r.text)).at(-1) || {};
      check('its record carries the workspace\'s key and the PR\'s row as its place, as Ready for review\'s does', [replyRec.key, replyRec.place], ['ACME-12', { view: 'prs', ref: 'api#41' }]);
      check('held: nothing posted yet, its toast offers Undo, the thread reads busy', [posted('POST /api/github/pr/thread/reply').length, words(q('.nb-undo', toastWith('Posting your reply')).firstChild), !!q('.cm-ghbusy', row('gh:T1'))], [0, 'Undo', true]);
      await shot('6-reply-held', '#rpanel');
      q('.nb-undo', toastWith('Posting your reply')).click();
      await sleep(900);
      await until(() => field(), 3000, 'the box back after Undo');
      check('Undo: nothing posted, the words still in the box', [posted('POST /api/github/pr/thread/reply').length, field() && field().value], [0, 'Closed it in the defer']);
      cmdEnter(field());
      await until(() => posted('POST /api/github/pr/thread/reply').length === 1, 5000, 'the reply posts after its hold');
      check('past the hold it posts to the Feedback tab\'s route, as its reply does', posted('POST /api/github/pr/thread/reply'), [{ ws: SPACE, url: API, thread: 'T1', body: 'Closed it in the defer' }]);
      await until(() => qa('.cm-ghr', row('gh:T1') || document.body).length === 2 && !field(), 8000, 'the reply shows under the thread, the box closed');
      check('the feedback read again: the reply under the thread, the box closed', [qa('.cm-ghr', row('gh:T1')).map(reply).pop(), !!field()], [['jo', 'Closed it in the defer'], false]);

      // Resolve and Unresolve: the Feedback tab's own route; the thread moves between the tabs
      q('[data-cm="resolve"]', row('gh:T1')).click();
      await until(() => posted('POST /api/github/pr/thread/resolve').length === 1);
      check('Resolve goes to the Feedback tab\'s route', posted('POST /api/github/pr/thread/resolve'), [{ ws: SPACE, url: API, thread: 'T1', resolved: true }]);
      await until(() => !row('gh:T1'), 8000, 'resolved, it leaves Open');
      tab('resolved').click();
      await until(() => row('gh:T1'), 8000, 'and shows in Resolved, in its round');
      check('resolved on GitHub: in Resolved, in round 1', folds().find(f => f[0] === 'Round 1'), ['Round 1', ['gh:T1']]);
      q('.tp-cr', row('gh:T1')).click();
      await until(() => q('[data-cm="reopen"]', row('gh:T1')));
      q('[data-cm="reopen"]', row('gh:T1')).click();
      await until(() => posted('POST /api/github/pr/thread/resolve').length === 2);
      check('Unresolve: the same route, resolved false', posted('POST /api/github/pr/thread/resolve')[1], { ws: SPACE, url: API, thread: 'T1', resolved: false });
      tab('open').click();
      await until(() => row('gh:T1'), 8000, 'open again');

      // a round started from PR feedback (Send to agent in the PRs pane) holds the threads it sent
      CB.prs.send();
      await until(() => q('.modal.pp-send .row-btns .ok'));
      q('.modal.pp-send .row-btns .ok').click();
      await until(() => posted('POST /api/reviews/pr-feedback').length === 1);
      await until(() => words(q('.modal.pp-send .row-btns .ok')) === 'Close', 8000, 'the round sent, the dialog says so');
      q('.modal.pp-send .row-btns .ok').click();
      CB.panes.show('comments', 'test');
      await until(() => folds().some(f => f[0] === 'Round 2'), 8000, 'the round sent shows in Comments');
      check('the round of PR feedback holds the threads it sent; none left "On GitHub"', folds(), [['Round 2', ['gh:T1', 'gh:T3', 'gh:R1']], ['Round 1', ['o1']]]);
      await shot('7-round-from-pr-feedback', '#rpanel');
      check('the page threw no error', ERRORS, []);
    } catch (err) {
      OUT.error = String((err && err.stack) || err);
    }
    const failed = OUT.cases.filter(c => !c.ok).length;
    OUT.passed = `${OUT.cases.length - failed} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT, null, 1);
  });
})();
