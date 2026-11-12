'use strict';
// boardcases.js: the browser tests of the Board's header, run in board.html (run.mjs): on the board
// of a laptop (1240px, a 1280px screen's but the right strip; 1472px, a 1512px one's), of a narrower
// window (900px) and of a wide screen less than one row's worth (2299px), the chips take a second row
// under the tabs, the search box, the dev env's and refresh lines, Refresh and Ask a question; from 2300px
// all of it is one row of 48px. Each time, with no chip pressed and with a stage chip or a state chip
// pressed, no part covers another, is clipped or reaches past the header, every chip takes a click at
// its middle, a pressed chip's count sits after the chips, and the drawer's top lines up under the
// header; the mode switch leading the header, in words or its icons alone as the header has room,
// and Review in place of the sections with none of their chips; Today's header, which has no chips, stays one row on a laptop; and the dev env's line counts a
// parked ticket, its tooltip holding the whole line, which a narrow header cuts. It writes {cases:
// [{label, ok, got, want}], error} into #out.
(async () => {
  const OUT = { cases: [] };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 8000) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) return false; await sleep(20); } return true; }
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });

  const NAMES = [['.bd-tab', e => e.dataset.view], ['.bd-mode', () => 'mode'], ['.bd-search', () => 'search'], ['.bd-stage', e => e.dataset.stage], ['.bd-chip.jira', () => 'jira'],
    ['.bd-chip', e => e.dataset.state], ['.bd-filter', () => 'count'], ['.dash-devenv', () => 'devenv'], ['.bd-when', () => 'refreshed'], ['.bd-refresh', () => 'refresh'], ['.bd-ask', () => 'ask']];
  const nameOf = e => NAMES.find(([s]) => e.matches(s))[1](e);
  const head = () => $('.bd-head');
  const parts = () => [...head().querySelectorAll(NAMES.map(([s]) => s).join(', '))].filter(e => e.getClientRects().length && e.getBoundingClientRect().width);
  const shown = e => [...e.children].filter(c => c.getClientRects().length).map(c => c.innerText.replace(/\s+/g, ' ').trim()).filter(Boolean);

  // layout is where the header's parts are: by row, over one another, clipped by a group, past the
  // header's padding, covered at their middle (the board moved left to bring a chip past the window's
  // edge into it); the header's height and the drawer's top under it.
  function layout() {
    const hr = head().getBoundingClientRect(), all = parts();
    const out = { rows: [[], []], overlaps: [], clipped: [], past: [], covered: [] };
    for (const e of all) out.rows[e.getBoundingClientRect().top - hr.top < 48 ? 0 : 1].push(nameOf(e));
    for (let i = 0; i < all.length; i++) {
      for (let j = i + 1; j < all.length; j++) {
        const a = all[i].getBoundingClientRect(), b = all[j].getBoundingClientRect();
        if (Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5) out.overlaps.push(nameOf(all[i]) + ' over ' + nameOf(all[j]));
      }
    }
    for (const e of all) {
      $('#host').style.marginLeft = ''; // measured where the header is, not where the last chip's check moved it
      const r = e.getBoundingClientRect();
      for (let p = e.parentElement; p !== head().parentElement; p = p.parentElement) {
        const pr = p.getBoundingClientRect();
        if (getComputedStyle(p).overflowX !== 'visible' && (r.right > pr.right + 0.5 || r.left < pr.left - 0.5)) { out.clipped.push(nameOf(e)); break; }
      }
      if (r.right > hr.right - 16 + 0.5) out.past.push(nameOf(e));
      if (!e.matches('.bd-chip')) continue;
      $('#host').style.marginLeft = -Math.max(0, r.left + r.width / 2 - innerWidth + 100) + 'px';
      const c = e.getBoundingClientRect(), hit = document.elementFromPoint(c.left + c.width / 2, c.top + c.height / 2);
      if (!e.contains(hit)) out.covered.push(nameOf(e));
    }
    $('#host').style.marginLeft = '';
    const dd = document.createElement('div');
    dd.className = 'dd';
    head().parentElement.append(dd);
    out.height = Math.round(head().getBoundingClientRect().height);
    out.drawerGap = Math.round(dd.getBoundingClientRect().top - head().getBoundingClientRect().bottom);
    dd.remove();
    return out;
  }
  const clean = { overlaps: [], clipped: [], past: [], covered: [], drawerGap: 1 };
  const fit = l => ({ overlaps: l.overlaps, clipped: l.clipped, past: l.past, covered: l.covered, drawerGap: l.drawerGap });
  const width = w => { $('#host').style.width = w + 'px'; };
  const press = sel => $(sel).click();

  const ROW1 = ['today', 'board', 'queue', 'reviews', 'mode', 'search', 'devenv'];
  const CHIPS = ['waiting', 'turn', 'working', 'progress', 'review', 'deploy', 'staging'];

  // ---- a show asked before the profile is in, as a page might before GET /api/profile answers,
  // waits for it: the frame is built once, of the profile's tabs and words
  async function beforeTheProfile() {
    const profile = wbprofile.get();
    wbprofile.reset();
    CB.dash.show();
    check('a show asked before the profile is in draws nothing yet', [$('#dash').classList.contains('hidden'), !!$('#dash .bd-tabs')], [true, false]);
    wbprofile.set(profile);
    CB.emit('profile');
    check('the profile in, the Dashboard shows, its tabs the profile\'s, the Queue among them',
      [$('#dash').classList.contains('hidden'), [...document.querySelectorAll('#dash .bd-tab')].map(e => e.dataset.view)], [false, ['today', 'board', 'queue', 'reviews']]);
  }

  async function board() {
    CB.dash.show();
    CB.dash.setView('board');
    CB.dash.refresh();
    await until(() => $('.bd-stage[data-stage="staging"]') && !$('.bd-stage[data-stage="staging"]').disabled && $('.bd-chip.jira'));
    check('the Board shows its chips, each stage counting its cards',
      [...document.querySelectorAll('.bd-stage')].map(e => [e.dataset.stage, e.querySelector('.bd-stage-n').textContent]),
      [['progress', '6'], ['review', '3'], ['deploy', '2'], ['staging', '2']]);
  }

  // ---- a laptop's board: the chips on a second row, every one whole and in its full words
  async function laptop() {
    width(1240);
    const l = layout();
    check('on a 1280px laptop the chips take a second row, under the tabs, search, dev env and refresh lines and buttons',
      l.rows, [[...ROW1, 'refreshed', 'refresh', 'ask'], [...CHIPS, 'jira']]);
    check('on a 1280px laptop no part covers another, is clipped or reaches past the header, every chip takes a click, the drawer under both rows', fit(l), clean);
    check('the stage chips say their names in full there', [...document.querySelectorAll('.bd-stage')].map(shown),
      [['6', 'In Progress'], ['3', 'In Review'], ['2', 'Ready to Ship'], ['2', 'Released']]);
    for (const sel of ['.bd-stage[data-stage="staging"]', '.bd-chip[data-state="working"]']) {
      press(sel);
      const p = layout(), count = $('.bd-filter'), last = $('.bd-stage[data-stage="staging"]');
      check(`with ${sel} pressed the count follows the chips on their row, over nothing`, {
        rows: p.rows, ...fit(p), count: /^\d+ of \d+ cards$/.test(count.textContent.trim()), after: count.getBoundingClientRect().left > last.getBoundingClientRect().right,
      }, { rows: [[...ROW1, 'refreshed', 'refresh', 'ask'], [...CHIPS, 'count', 'jira']], ...clean, count: true, after: true });
      press(sel);
    }
  }

  // ---- other widths of two rows: the user's 1512px laptop, a narrow window, a wide screen's board
  // short of one row
  async function twoRows() {
    for (const [w, row1, label] of [[1472, [...ROW1, 'refreshed', 'refresh', 'ask'], 'a 1512px laptop'], [900, [...ROW1, 'refresh', 'ask'], 'a 900px board'],
      [2299, [...ROW1, 'refreshed', 'refresh', 'ask'], 'a 2299px board']]) {
      width(w);
      for (const sel of ['', '.bd-stage[data-stage="deploy"]', '.bd-chip[data-state="waiting"]']) {
        if (sel) press(sel);
        const l = layout();
        check(`on ${label}${sel ? ' with ' + sel + ' pressed' : ''} the chips take a second row, none covered, clipped or past the header`,
          { rows: l.rows, ...fit(l) }, { rows: [row1, [...CHIPS, ...(sel ? ['count'] : []), 'jira']], ...clean });
        if (sel) press(sel);
      }
    }
    width(900);
    check('a 900px board gives the stage chips their short names and the state chips and the Jira chip their numbers alone',
      [...document.querySelectorAll('.bd-stage, .bd-chip[data-state], .bd-chip.jira')].map(shown),
      [['1'], ['2'], ['3'], ['6', 'Progress'], ['3', 'Review'], ['2', 'Ship'], ['2', 'Released'], ['2 in Jira']]);
  }

  // ---- a wide screen's board: one row of 48px holds it all
  async function oneRow() {
    for (const w of [2300, 2560]) {
      width(w);
      for (const sel of ['', '.bd-stage[data-stage="staging"]']) {
        if (sel) press(sel);
        const l = layout();
        check(`a ${w}px board holds the header in one row of 48px${sel ? ', a stage chip pressed' : ''}, nothing covered, clipped or past it`,
          { rows: l.rows, height: l.height, ...fit(l) },
          { rows: [['today', 'board', 'queue', 'reviews', 'mode', 'search', ...CHIPS, ...(sel ? ['count'] : []), 'jira', 'devenv', 'refreshed', 'refresh', 'ask'], []], height: 48, ...clean });
        if (sel) press(sel);
      }
    }
  }

  // ---- the Board's modes: the switch leads the header in words on a laptop, its icons alone on a
  // 900px board; Review hides the chips, the search box and Clean up and shows the review board's
  // host in place of the sections, one row of 48px, the Board tab saying the mode, which the store
  // keeps and Today leaves alone; Implementation brings the chips back
  async function modes() {
    const opts = () => [...document.querySelectorAll('.bd-mode-opt')].map(b => [b.dataset.mode, b.getAttribute('aria-pressed'),
      getComputedStyle(b.querySelector('.bd-mode-l')).display === 'none' ? 'icon' : 'words']);
    width(900);
    check('a 900px board shows the mode switch\'s icons alone', opts(), [['implementation', 'true', 'icon'], ['review', 'false', 'icon']]);
    width(1240);
    check('a laptop\'s board shows its words, Implementation pressed', opts(), [['implementation', 'true', 'words'], ['review', 'false', 'words']]);
    const state = () => ({ review: !$('#dashReviewBoard').classList.contains('hidden'), sections: !$('#dashBoard').classList.contains('hidden'), search: !$('.bd-search').classList.contains('hidden'),
      chips: !!$('.bd-chips'), cleanup: !!$('.bd-cleanup'), rows: layout().height > 48 ? 2 : 1, title: $('#bdTabBoard').title, mode: CB.dash.boardMode(), stored: store.get('board.mode', '') });
    const impl = state();
    press('.bd-mode-opt[data-mode="review"]');
    check('Review shows the review board\'s host in place of the sections, without the chips, the search box or Clean up, in one row of 48px', [impl, state(), opts()], [
      { review: false, sections: true, search: true, chips: true, cleanup: true, rows: 2, title: 'Board: your tickets and sessions by status (B)', mode: 'implementation', stored: '' },
      { review: true, sections: false, search: false, chips: false, cleanup: false, rows: 1, title: 'Board, Review mode: the pull requests you review, by where they stand (B)', mode: 'review', stored: 'review' },
      [['implementation', 'false', 'words'], ['review', 'true', 'words']]]);
    CB.dash.setView('today');
    check('Today shows no mode switch, and the Board comes back in Review', [!!$('.bd-mode:not(.hidden)'), (CB.dash.setView('board'), state().review)], [false, true]);
    CB.dash.setBoardMode('implementation');
    check('Implementation brings the sections and the chips back', [state().sections, state().chips, store.get('board.mode', '')], [true, true, 'implementation']);
  }

  // ---- Today on a laptop: no chips, so one row of 48px, the drawer under it
  async function today() {
    width(1240);
    CB.dash.setView('today');
    const l = layout();
    check('on a 1280px laptop Today\'s header, which has no chips, is one row of 48px, the drawer under it',
      { rows: l.rows, height: l.height, ...fit(l) }, { rows: [['today', 'board', 'queue', 'reviews', 'devenv', 'refreshed', 'refresh', 'ask'], []], height: 48, ...clean });
    CB.dash.setView('board');
  }

  // ---- the dev env's line with a ticket parked: its count after those waiting, and the whole line in its
  // tooltip, the lock's reason first and the times as clock times, as a header too narrow for the line
  // cuts its end
  async function devEnvLine() {
    width(1240);
    DASHBOARD.devEnv.queue.push({ ticket: 'SBX-26', reason: 'deploy + test', since: ago(40), seen: ago(0), parked: ago(10), alive: true, polling: true, lives: true, pos: null });
    CB.dash.refresh();
    await until(() => / · 1 parked$/.test($('.dash-devenv').textContent));
    const clock = /(\w{3} \d+ )?\d\d:\d\d$/;
    check('the dev line counts the parked after those waiting, and its tooltip says the whole line',
      [/ · 1 waiting · 1 parked$/.test($('.dash-devenv').textContent), $('.dash-devenv').title.split('\n').map(l => l.replace(clock, 'HH:MM'))],
      [true, ['Lock: QA of the totals on dev', 'dev runs SBX-13 (api, worker, web), deployed HH:MM', 'lock SBX-13 expires HH:MM', '1 waiting', '1 parked']]);
    DASHBOARD.devEnv.queue.pop();
    CB.dash.refresh();
    await until(() => !/parked/.test($('.dash-devenv').textContent));
  }

  const write = () => { document.getElementById('out').textContent = JSON.stringify({ ...OUT, passed: `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}` }, null, 1); };
  try {
    for (const phase of [beforeTheProfile, board, laptop, twoRows, oneRow, modes, today, devEnvLine]) {
      OUT.phase = phase.name;
      await phase();
      write();
    }
    delete OUT.phase;
  } catch (err) { OUT.error = String(err && err.stack || err); }
  check('the page threw no error, and toasted nothing', [ERRORS, TOASTS], [[], []]);
  OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
  document.getElementById('out').textContent = JSON.stringify(OUT, null, 1);
})();
