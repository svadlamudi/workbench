'use strict';
// hidden-rereviewcases.js: the hidden-buttons sweep (w127e) on a review space's Rounds pane, run in
// hidden-rereview.html (run.mjs). What the state rules out keeps its place, off, saying why, and a
// click on it does nothing: the drafting line with no drafts; Ask the agent to re-check on a review
// that posted no comments; a posted review's On GitHub with no link kept; a thread's link and Reply…
// with no thread link, or folded into the review's body; the Changes view's On GitHub when not pushed
// since or with no commit recorded, and its Update to latest when up to date or the worktree cannot
// be read. Two reviews are posted before the app reads them: review 1 (api#308 with its link kept,
// web#44 without) has the nine threads, p2 folded into its body; review 2 posted no comments. It
// writes {cases: [{label, ok, got, want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label: `w127e: ${label}`, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(20); } return true; }
  const q = s => document.querySelector(s);
  const qa = s => [...document.querySelectorAll(s)];
  const words = el => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
  const off = el => (el ? [words(el), el.disabled === true, el.title] : null);

  const { SPACE, API, WEB } = PUBLISH, iso = t => new Date(t).toISOString(), now = Date.now(), hour = 3600e3;
  const { ids } = REREVIEW;
  REVIEW.published = [
    { at: iso(now - 72 * hour), url: API, event: 'request_changes', head: 'a'.repeat(40), reviewURL: API + '#pullrequestreview-1', inline: ids.filter((_, i) => i % 2 === 0) },
    { at: iso(now - 72 * hour + 1000), url: WEB, event: 'comment', head: 'b'.repeat(40), inline: ids.filter((_, i) => i % 2 === 1 && i !== 1), folded: [ids[1]] },
    { at: iso(now - hour), url: API, event: 'approve', head: 'c'.repeat(40), reviewURL: API + '#pullrequestreview-2' },
  ];
  RE.threads[1].thread = '';
  RE.threads[2].threadURL = API + '#discussion_r2';
  // what changed since: api#308 not pushed since, web#44 with no commit recorded, tools behind (its
  // newest push not fetched), docs whose worktree cannot be read
  const real = window.fetch;
  window.fetch = async (url, opts) => {
    if (!/\/api\/reviews\/rereview\/changes/.test(String(url))) return real(url, opts);
    return new Response(JSON.stringify({ from: 1, to: 0, repos: [
      { repo: 'api-308', from: 'a'.repeat(40), to: 'a'.repeat(40), files: [], commits: [] },
      { repo: 'web-44', from: '', to: '', files: [{ path: 'app.ts', rel: 'web-44/app.ts', status: 'M', adds: 1, dels: 1 }], commits: [] },
      { repo: 'tools', from: 'd'.repeat(40), to: 'e'.repeat(40), behind: true, files: [], commits: [] },
      { repo: 'docs', from: 'f'.repeat(40), to: '', error: 'not a git worktree', files: [], commits: [] }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };

  addEventListener('DOMContentLoaded', async () => {
    try {
      await until(() => window.READY, 30000, 'the app is ready');
      const calls = [];
      for (const k of ['recheck', 'reply', 'update']) { const f = CB.rereview[k]; CB.rereview[k] = (...a) => { calls.push(k); return f && f(...a); }; }
      await CB.reviews.load(SPACE);
      CB.inventory.refresh();
      CB.panes.show('rounds');
      await until(() => qa('.pa.rd .rd-rb').length === 2, 10000, 'two reviews listed');
      const rbs = () => qa('.pa.rd .rd-rb'), view = () => q('.pa.rd .pa-drill'), chip = id => q(`.pa.rd .pa-drill-bar [data-pa-dv="${id}"]`);
      check('the reviews, newest first', rbs().map(b => words(b.querySelector('.rd-rh > b'))), ['Review 2', 'Review 1']);

      // ---- the drafting line, no drafts
      const drafting = q('.pa.rd .rd-drafting');
      check('the list keeps the drafting line with no drafts, off, saying why', [words(drafting && drafting.querySelector('.m')), drafting && drafting.disabled, drafting && drafting.title],
        ['Drafting review 3 · no drafts', true, 'No drafts yet: comment in the diff; Submit to GitHub… posts them']);

      // ---- review 2 posted no comments: its re-check off
      const ask = rbs()[0].querySelector('[data-rd="recheck"]');
      check('the newest review posted no comments: Ask the agent to re-check stays, off, saying why', off(ask), ['Ask the agent to re-check', true, 'This review posted no comments to re-check']);
      ask.click();
      await sleep(100);
      check('a click on it asks nothing', calls, []);

      // ---- review 1: its note, its threads, its changes
      rbs()[1].click();
      await until(() => !!view() && !!chip('note'), 10000, 'review 1\'s detail');
      chip('note').click();
      await until(() => qa('.pa.rd .pa-drill .rd-dsec .tp-link').length >= 2, 5000, 'review 1 as posted');
      const posted = qa('.pa.rd .pa-drill .tp-link').filter(e => words(e) === 'On GitHub').map(e => [e.tagName, e.disabled === true, e.title]);
      check('as posted: api#308\'s On GitHub a link, web#44\'s off, its link not kept',
        posted, [['A', false, 'Opens the review on GitHub'], ['BUTTON', true, 'Posted before Workbench kept the review\'s link']]);

      if (chip('comments')) chip('comments').click(); // a review space's threads are in its Note view
      const ans = id => q(`.pa.rd .rd-ans[data-id="${id}"]`);
      await until(() => !!ans(ids[0]) && !!ans(ids[1]), 5000, 'review 1\'s threads');
      check('a thread folded into the review\'s body: Reply… off, saying why', off(ans(ids[1]).querySelector('[data-rd="reply"]')), ['Reply…', true, 'Folded into the review\'s body: no thread to reply on']);
      check('a thread on GitHub: Reply… on', ans(ids[0]).querySelector('[data-rd="reply"]').disabled, false);
      ans(ids[1]).querySelector('[data-rd="reply"]').click();
      await sleep(100);
      check('a click on the off Reply… opens no reply box', [!!q('.pa.rd .rd-reply'), calls], [false, []]);
      // a thread opened in place goes to its line in the editor too: that is not what these cases read
      CB.pane.reveal = () => {};
      const link = id => { const a = ans(id); a.querySelector('.tp-cr').click(); return a; };
      link(ids[1]);
      await until(() => !!ans(ids[1]).querySelector('.tp-crx .tp-link'), 5000, 'p2 open');
      check('the folded thread, open: its link off, folded into the review\'s body', off(ans(ids[1]).querySelector('.tp-crx .tp-link')), ['The thread on GitHub', true, 'Folded into the review\'s body: no thread on GitHub']);
      link(ids[0]);
      await until(() => !!ans(ids[0]).querySelector('.tp-crx .tp-link'), 5000, 'p1 open');
      check('a thread with no link recorded, open: its link off, saying so', off(ans(ids[0]).querySelector('.tp-crx .tp-link')), ['The thread on GitHub', true, 'No thread link recorded']);
      link(ids[2]);
      await until(() => !!ans(ids[2]).querySelector('.tp-crx .tp-link'), 5000, 'p3 open');
      check('a thread with its link: a link', [ans(ids[2]).querySelector('.tp-crx .tp-link').tagName, ans(ids[2]).querySelector('.tp-crx .tp-link').getAttribute('href')], ['A', API + '#discussion_r2']);

      chip('changes').click();
      await until(() => qa('.pa.rd .pa-drill [data-rd="update"]').length === 4, 10000, 'review 1\'s changes, a section per repo');
      const secs = qa('.pa.rd .pa-drill .rd-dsec').filter(s => s.querySelector('[data-rd="update"]'));
      const gh = s => { const e = [...s.querySelectorAll('.tp-h .tp-link')].find(x => words(x) === 'On GitHub'); return e ? [e.disabled === true, e.title] : null; };
      check('On GitHub: off when not pushed since, or when no commit was recorded; none for a repo with no PR',
        secs.map(gh), [[true, 'Not pushed since this review'], [true, 'Not recorded which commit the review saw'], null, null]);
      check('Update: off and "Up to date" when up to date, on when behind, off when the worktree cannot be read, saying why',
        secs.map(s => off(s.querySelector('[data-rd="update"]'))),
        [['Up to date', true, 'The space has the PR\'s newest push'], ['Up to date', true, 'The space has the PR\'s newest push'],
          ['Update to latest', false, 'Brings the space\'s worktrees to their PRs\' heads; drafts on changed lines show as outdated'], ['Update to latest', true, 'Cannot read docs\'s worktree: not a git worktree']]);
      secs[0].querySelector('[data-rd="update"]').click();
      secs[3].querySelector('[data-rd="update"]').click();
      await sleep(100);
      check('a click on an off Update updates nothing', calls, []);
      check('the page threw no error', ERRORS, []);
    } catch (err) { OUT.error = String((err && err.stack) || err); }
    if (!OUT.error) OUT.error = (window.ERRORS || []).join('\n') || null;
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT);
  });
})();
