'use strict';
// reviewscases.js: the browser tests of the Dashboard's Reviews view (web/reviews.js), run in
// reviews.html (run.mjs): the list read as the view shows, its sections in their order with their
// counts and Your PRs folded, the tab's badge, a group's head, a PR's line, a fold, the team chips
// widening it to Other teams, Group by Team, the ticket box filled by a group's key, Dismiss hiding a
// PR and Show dismissed with Restore, Open review workspace posting the review space and following
// it (a lone PR its PR space), Add to review board tracking a group the review board would not show,
// the list it shares with the review board, and Refresh asking for ?fresh=1. It writes {cases: [{label, ok, got,
// want}], error} into #out.
(async () => {
  const OUT = { cases: [] };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 4000) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) return false; await sleep(10); } return true; }
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const q = s => document.querySelector(s);
  const qa = s => [...document.querySelectorAll(s)];
  const words = el => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
  const heads = () => qa('.rv-fold').map(b => `${words(b.querySelector('span'))} ${words(b.querySelector('.rv-count'))}`);
  // texts are the words of an element's parts, its leaves' in order
  const texts = el => [...el.querySelectorAll('*')].filter(n => !n.children.length && words(n)).map(words);

  try {
    CB.emit('dash-view', { view: 'reviews' });
    await until(() => /from GitHub/.test(words(q('.rv-list'))));
    check('a first fetch still running says so, Refresh busy', [words(q('.rv-list')), words(q('.rv-refresh'))], ['Fetching the open pull requests from GitHub…', 'Fetching…']);
    await until(() => !!q('.rv-sec'), 8000);
    check('the list is read again soon, until the server has it', READS, 2);
    check('the sections in their order, with their counts', heads(), ['Needs your review 3', 'Your team 1', 'Waiting on author 1', 'Approved 1', 'Your PRs 1']);
    check('Your PRs starts folded', qa('.rv-sec[data-section="mine"] .rv-pr').length, 0);
    check('the tab counts what needs your review', BADGES[BADGES.length - 1], ['reviews', 3, '3 pull requests need your review']);
    check('a group\'s head: key, summary, repos, authors and Open review workspace', texts(q('.rv-sec[data-section="needs"] .rv-ghead')),
      ['ABC-12', 'Page the export', '·', 'api, web', '·', 'alice', 'Open review workspace']);
    check('a PR\'s line', texts(q('.rv-pr[data-url="https://github.com/acme/api/pull/175"]')).map(t => t.replace(/^\d+[mhdw]$/, 'AGE')),
      ['api', '#175', 'high', 'ABC-12: Page the export', 'alice', '+120', '-4', 'AGE', 'requested']);

    q('.rv-fold[data-sec="mine"]').click();
    check('a fold opens Your PRs, and the store keeps it', [qa('.rv-sec[data-section="mine"] .rv-pr').length, store.get('reviews.folds')], [1, { mine: false }]);

    q('.rv-chip[data-team="team-blue"]').click();
    check('a chip beyond your team brings Other teams', heads().pop(), 'Other teams 1');
    q('.rv-chip[data-team="*"]').click();
    check('All lists every team\'s', [heads().pop(), qa('.rv-chip[aria-pressed="true"]').map(c => c.dataset.team)], ['Other teams 2', ['*']]);

    q('.rv-opt[data-rv="group"][data-v="team"]').click();
    check('Group by Team puts team heads over the groups', qa('.rv-sec[data-section="needs"] .rv-team').map(t => texts(t).join(' ')), ['Team Red 2', 'No team 1']);
    q('.rv-opt[data-rv="group"][data-v="ticket"]').click();

    q('.rv-key[data-key="ABC-12"]').click();
    check('a group\'s key fills the ticket box and filters to it', [q('.rv-filter-in').value, heads()], ['ABC-12', ['Needs your review 2', 'Approved 1']]);
    q('.rv-filter-x').click();
    check('✕ clears it', [q('.rv-filter-in').value, heads().length], ['', 6]);

    q('[data-rv="dismiss"][data-url="https://github.com/acme/api/pull/175"]').click();
    check('Dismiss hides a PR until it changes', [qa('.rv-pr[data-url="https://github.com/acme/api/pull/175"]').length, heads()[0], TOASTS.pop()],
      [0, 'Needs your review 2', 'Dismissed acme/api#175 until it changes']);
    q('[data-rv="dismissed"]').click();
    check('Show dismissed lists it with Restore', words(q('.rv-pr.rv-gone [data-rv="restore"]')), 'Restore');
    q('.rv-pr.rv-gone [data-rv="restore"]').click();
    check('Restore shows it again', [qa('.rv-pr.rv-gone').length, heads()[0], q('[data-rv="dismissed"]')], [0, 'Needs your review 3', null]);

    q('.rv-sec[data-section="needs"] [data-rv="open"][data-gid="ABC-12"]').click();
    await until(() => FOLLOWED.length === 1);
    check('Open review workspace posts the ticket\'s review space with its PRs, then follows it', [POSTS[0], FOLLOWED[0].path], [{ path: '/api/askspaces', body: {
      kind: 'review', key: 'ABC-12', urls: ['https://github.com/acme/api/pull/175', 'https://github.com/acme/web/pull/12', 'https://github.com/acme/worker/pull/9'] } },
    '/home/you/code/spaces/review-abc-12']);
    q('.rv-sec[data-section="needs"] [data-rv="open"][data-gid="https://github.com/acme/worker/pull/7"]').click();
    await until(() => FOLLOWED.length === 2);
    check('a PR of no ticket opens its PR space', POSTS[1].body, { kind: 'pr', url: 'https://github.com/acme/worker/pull/7' });

    check('a group the review board shows anyway offers no Add to review board; another team\'s does',
      [qa('.rv-sec[data-section="needs"] [data-rv="track"]').length, qa('.rv-sec[data-section="other"] [data-rv="track"]').map(b => [b.dataset.gid, b.getAttribute('aria-pressed')])],
      [0, [['PROJ-124', 'false'], ['https://github.com/acme/worker/pull/11', 'false']]]);
    q('.rv-sec[data-section="other"] [data-rv="track"][data-gid="PROJ-124"]').click();
    check('Add to review board tracks its PRs in the store, pressed, and says so',
      [store.get('reviews.tracked'), q('.rv-sec[data-section="other"] [data-rv="track"][data-gid="PROJ-124"]').getAttribute('aria-pressed'), TOASTS.pop()],
      [{ 'https://github.com/acme/web/pull/20': true }, 'true', 'Added PROJ-124 to the review board']);
    q('.rv-sec[data-section="other"] [data-rv="track"][data-gid="PROJ-124"]').click();
    check('pressed again it untracks them', [store.get('reviews.tracked'), TOASTS.pop()], [{}, 'Took PROJ-124 off the review board']);
    check('the list the review board reads is the view\'s, an answer without merged PRs having none', [CB.reviewsView.state().answer.prs.length, CB.reviewsView.state().answer.merged], [10, []]);

    q('[data-rv="refresh"]').click();
    await until(() => FRESH === 1);
    check('Refresh asks for the list fetched anew', FRESH, 1);
  } catch (err) { OUT.error = String(err && err.stack || err); }
  check('the page threw no error', ERRORS, []);
  OUT.passed = `${OUT.cases.filter(x => x.ok).length} of ${OUT.cases.length}`;
  document.getElementById('out').textContent = JSON.stringify(OUT, null, 1);
})();
