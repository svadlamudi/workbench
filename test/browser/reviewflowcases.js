'use strict';
// reviewflowcases.js: the browser test of the reviewer flow, run in reviewflow.html (run.mjs). A review
// asked of you with no space is an inventory item whose primary is Start review, naming what it makes;
// opening it shows the request page: who asked, the PRs with their CI, Review myself, no agent and Add
// to Review board only; Enter starts the review with its agent, Review myself starts it without one.
// The space's start and reviewer run are fakes recording their calls. It writes {cases: [{label, ok,
// got, want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(50); } return true; }
  const q = s => document.querySelector(s);
  const qa = s => [...document.querySelectorAll(s)];
  const words = el => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
  const PATH = 'review-request:PROJ-12', SPACE = '/home/me/ws/review-proj-12';
  const page = () => q('#tabview section[data-tab="review-request"] .rf-page');
  addEventListener('DOMContentLoaded', async () => {
    try {
      const calls = [];
      CB.askSpace = { ...CB.askSpace, startReview: async body => { calls.push(['start', body]); return { path: SPACE }; }, runReviewer: async path => { calls.push(['run', path]); return 'review-proj-12-claude'; } };
      await until(() => READY);
      await CB.reviewFlow.read({ force: true });
      await until(() => !!CB.inventory.get(PATH));
      const item = CB.inventory.get(PATH);
      check('a review asked of you with no space is an item of its own', item && [item.kind, item.key, item.title, item.next], ['review-request', 'PROJ-12', 'Full mailboxes fail apart', { actor: 'you', text: 'You: start review' }]);
      check('it stands at Request', item && item.stage.cur, 'request');
      const primary = CB.shell.primary.current(PATH);
      check('its primary is Start review, naming what it makes', primary && [primary.id, primary.label, primary.consequence],
        ['start-review', 'Start review', 'Start creates review-proj-12 with a worktree per PR (api-308, web-44) and a review agent.']);

      CB.inventory.activate(PATH);
      await until(() => !!page());
      check('opening it shows who asked and how many PRs', [words(q('.rf-head h2')), words(q('.rf-from'))], ['alex asked for your review · 2 PRs', 'PROJ-12 · from GitHub']);
      check('a row per PR with its CI, its review chip and its size', qa('.rf-pr').map(r => [words(r.querySelector('.rf-ref')), r.querySelector('.rf-ci').className, words(r.querySelector('.rf-chip')), words(r.querySelector('.rf-size'))]),
        [['api#308', 'rf-ci bad', 'Review required', '+58 -8'], ['web#44', 'rf-ci ok', 'Review required', '+10 -2']]);
      check('it offers starting without the agent and adding to the board', qa('.rf-acts .btn').map(words), ['Review myself, no agent', 'Add to Review board only']);
      check('the keys and the consequence are spelled out', [words(q('.rf-keys')).replace('Ctrl+', '⌘'), words(q('.rf-note'))], ['↵ start · ⌘↵ add', 'Start creates review-proj-12 with a worktree per PR (api-308, web-44) and a review agent.']);

      page().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      await until(() => calls.length === 2);
      const urls = ['https://github.com/acme/api/pull/308', 'https://github.com/acme/web/pull/44'];
      check('Enter makes the space and runs its reviewer', calls.slice(), [['start', { key: 'PROJ-12', urls, chat: true }], ['run', SPACE]]);

      // the request page takes the keyboard at its first frame, but never from a control picked in it
      // before that frame came (frames held here, as a busy page holds them)
      {
        const raf = window.requestAnimationFrame, held = [];
        const open = async pick => {
          window.requestAnimationFrame = cb => { held.push(cb); return 0; };
          CB.reviewFlow.openRequest(CB.reviewFlow.requests()[0]);
          await until(() => !!page());
          const btn = q('.rf-acts .btn');
          if (pick) btn.focus();
          window.requestAnimationFrame = raf;
          for (const cb of held.splice(0)) cb(performance.now());
          await sleep(50);
          return document.activeElement === (pick ? btn : page());
        };
        check('the request page has the keyboard once its frame comes; a button picked in it before then keeps it', [await open(false), await open(true)], [true, true]);
      }
      // the inventory redrawing the request page (its Next or its primary changed) keeps the keyboard
      // on the control that had it: a button, a PR's link, or the page itself
      {
        CB.reviewFlow.openRequest(CB.reviewFlow.requests()[0]);
        await until(() => !!page());
        const remount = () => { let h = page().parentElement; while (h && !('_html' in h)) h = h.parentElement; h._html = 'changed'; CB.emit('inventory'); };
        const kept = async (pick, same) => {
          const was = pick();
          was.focus();
          remount();
          await sleep(50);
          const now = document.activeElement;
          return [!was.isConnected, now !== was && same(now)];
        };
        check('a redraw of the request page keeps the keyboard on the same control: Review myself, a PR\'s link, the page',
          [await kept(() => q('.rf-acts [data-act="self"]'), n => n.matches('.rf-acts [data-act="self"]')),
            await kept(() => qa('.rf-pr a[href]')[1], n => n === qa('.rf-pr a[href]')[1]),
            await kept(() => page(), n => n === page())],
          [[true, true], [true, true], [true, true]]);
      }
      calls.length = 0;
      CB.reviewFlow.openRequest(CB.reviewFlow.requests()[0]);
      await until(() => !!page());
      q('.rf-acts [data-act="self"]').click();
      await until(() => calls.length === 1);
      await sleep(100);
      check('Review myself makes the space with no agent and no chat', calls.slice(), [['start', { key: 'PROJ-12', urls, chat: false }]]);
      // a3-56: a review space not started lands on its first changed file, Changes and the PRs
      // beside it, with no pane maximized over the code
      {
        const P = CB.panes, real = { show: P.show, maximize: P.maximize, maximized: P.maximized, open: CB.reviews.open, current: CB.ws.current, changes: S.changes }, laid = [];
        P.show = id => laid.push(['show', id]); P.maximize = (id, on) => laid.push(['maximize', id, on]); P.maximized = slot => slot === 'right';
        CB.reviews.open = file => laid.push(['open', file]); CB.ws.current = () => SPACE;
        S.changes = { files: [{ path: 'api/gone.go', status: 'D' }, { path: 'api/export.go', status: 'A' }] };
        await CB.reviewFlow.showRequest(SPACE);
        Object.assign(P, { show: real.show, maximize: real.maximize, maximized: real.maximized }); CB.reviews.open = real.open; CB.ws.current = real.current; S.changes = real.changes;
        check('a space not started lands on its first changed file, Changes and the PRs beside, nothing maximized', laid,
          [['maximize', 'right', false], ['show', 'changes'], ['show', 'prs'], ['open', SPACE + '/api/export.go']]);
      }
      // a3-56: the first changed file lands once the space's changes are read, however late the read
      // answers and whether or not the page draws frames meanwhile (a hidden tab draws none), and
      // nothing lands once another workspace shows
      {
        const P = CB.panes, real = { show: P.show, maximize: P.maximize, maximized: P.maximized, open: CB.reviews.open, current: CB.ws.current, changes: S.changes, raf: window.requestAnimationFrame };
        const files = { files: [{ path: 'api/export.go', rel: 'api/export.go', status: 'A' }] };
        const lay = async ({ readAt, frames = true, leave = false }) => {
          const opened = [];
          let shown = SPACE;
          P.show = () => {}; P.maximize = () => {}; P.maximized = () => false;
          CB.reviews.open = file => opened.push(file); CB.ws.current = () => shown;
          if (!frames) window.requestAnimationFrame = () => 0;
          S.changes = null;
          let settled = false;
          const laid = CB.reviewFlow.showRequest(SPACE).then(() => { settled = true; });
          if (leave) { await sleep(100); shown = '/home/me/ws/other'; CB.emit('workspace', { path: shown }); }
          await sleep(readAt);
          S.changes = files;
          CB.emit('changes');
          await until(() => settled || opened.length > 0, readAt + 3000, false);
          await sleep(50);
          window.requestAnimationFrame = real.raf;
          Object.assign(P, { show: real.show, maximize: real.maximize, maximized: real.maximized }); CB.reviews.open = real.open; CB.ws.current = real.current; S.changes = real.changes;
          CB.emit('changes');
          return [settled, opened];
        };
        check('a3-56: changes read 6s after the space opens still land it on its first changed file', await lay({ readAt: 6000 }), [true, [SPACE + '/api/export.go']]);
        check('a3-56: with no frames drawn (a hidden tab), the read still lands it on its first changed file', await lay({ readAt: 200, frames: false }), [true, [SPACE + '/api/export.go']]);
        check('a3-56: once another workspace shows, its read opens nothing and the wait ends', await lay({ readAt: 200, leave: true }), [true, []]);
      }
      {
        // perf2: a read of the PRs to review names the answer read last; on the server's 304 the
        // requests stand as they were
        const had = CB.reviewFlow.requests().length, from = FLOW.answers.length;
        await CB.reviewFlow.read({ force: true, fresh: true });
        await CB.reviewFlow.read({ force: true, fresh: true });
        check('perf2: the PRs to review read again name the answer read last; a 304 keeps the requests', [FLOW.answers[0], FLOW.answers.slice(from), had > 0, CB.reviewFlow.requests().length], [200, [304, 304], true, had]);
      }
      // Z5-04: opened from the Board, the request page keeps the tab row with Board marked; Esc and ⌘[
      // go back to the Board, and no "‹ workspace" chip offers another way
      {
        const press = init => page().dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));
        const row = () => [qa('#homeTabs .tab').length > 0, words(q('#homeTabs .tab[aria-selected="true"]')), !!q('#homeTabs [data-back]')];
        const back = [];
        for (const init of [{ key: 'Escape' }, { key: '[', code: 'BracketLeft', metaKey: true }]) {
          CB.shell.tabs.show('board', 'test');
          CB.reviewFlow.openRequest(CB.reviewFlow.requests()[0]);
          await until(() => !!page());
          back.push(row());
          press(init);
          await until(() => CB.shell.tabs.current() !== 'review-request', 2000);
          back.push(CB.shell.tabs.current());
        }
        check('Z5-04: the request page opened from the Board keeps the tabs, Board marked; Esc and ⌘[ return to the Board',
          back, [[true, 'Board', false], 'board', [true, 'Board', false], 'board']);
      }
      {
        // w127e: at a step with nothing to do the request page keeps its primary's slot, off, saying why
        const real = CB.shell.primary.currentFor, made = calls.length;
        CB.shell.primary.currentFor = () => null;
        try {
          CB.reviewFlow.openRequest(CB.reviewFlow.requests()[0]);
          await until(() => !!page() && !!q('#tabview section[data-tab="review-request"] .rf-frame .bp'));
          const bp = q('#tabview section[data-tab="review-request"] .rf-frame .bp');
          check('w127e: no primary at its step: Start review keeps its slot, off, saying why', [words(bp), bp.disabled, bp.title], ['Start review', true, 'Nothing to do at this step']);
          bp.click();
          await sleep(100);
          check('w127e: a click on it starts nothing', calls.length - made, 0);
        } finally { CB.shell.primary.currentFor = real; }
      }
      check('the page threw no error', ERRORS, []);
    } catch (err) { OUT.error = String((err && err.stack) || err); }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT, null, 1);
  });
})();
