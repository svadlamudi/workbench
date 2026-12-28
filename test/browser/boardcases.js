'use strict';
// boardcases.js: the browser tests of the Board's header, run in board.html (run.mjs): on the board
// of a laptop (1240px, a 1280px screen's but the right strip; 1472px, a 1512px one's), of a narrower
// window (900px) and of a screen just short of one row's worth (1799px), the chips take a second row
// under the tabs, the search box, the dev env's line, Refresh with its age and Ask a question; from 1800px
// all of it is one row of 48px. The header has no chip a lane's head says already (no stage chips).
// Each time, with no chip pressed and with a state chip pressed, no part covers another, is clipped or reaches past the header, every chip takes a click at
// its middle, a pressed chip's count sits after the chips, and the drawer's top lines up under the
// header; the mode switch leading the header, in words or its icons alone as the header has room,
// and Review in place of the sections with none of their chips; Today's header, which has no chips, stays one row on a laptop; and the dev env's line counts a
// parked ticket, its tooltip holding the whole line, which a narrow header cuts; and the Board's
// sections, lanes and drawer on a laptop (fitting); a To Do card dropped on a working lane, or moved there from
// its menu, opening Start session on it, the lane picking the button Enter runs, Cancel and Esc leaving it
// where it was (dragStart). It writes {cases:
// [{label, ok, got, want}], error} into #out.
(async () => {
  const OUT = { cases: [] };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 8000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(20); } return true; }
  // upon is until for what a change sets going: it answers in the microtask of the change (upon.js)
  const upon = (fn, ms = 8000, label) => window.upon(fn, ms).then(ok => { if (!ok && label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return ok; });
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  // views draw once a frame (CB.draws, perf r33); a look right after an action comes after its frame
  const settleDraws = () => { if (window.CB && CB.draws) CB.draws.flush(); };

  const NAMES = [['.bd-tab', e => e.dataset.view], ['.bd-mode', () => 'mode'], ['.bd-search', () => 'search'], ['.bd-chip.jira', () => 'jira'],
    ['.bd-chip', e => e.dataset.state], ['.bd-filter', () => 'count'], ['.dash-devenv', () => 'devenv'], ['.bd-refresh', () => 'refresh'], ['.bd-ask', () => 'ask']];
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

  // ---- motion (CB.motion and the sheets' tokens). The run asks for reduced motion and draws no
  // frames: motionOn lifts both the helper's reading and the sheets' reduced-motion rules for a case,
  // settle ends what runs (a pulse runs on), and motionOn(false) puts both back for the same change
  // made again, which then moves nothing.
  const REDUCE = [];
  function motionOn(on) {
    if (on) {
      CB.motion.reduced(false);
      for (const sheet of document.styleSheets) {
        for (let i = sheet.cssRules.length - 1; i >= 0; i--) {
          const r = sheet.cssRules[i];
          if (r.media && /prefers-reduced-motion:\s*reduce/.test(r.media.mediaText)) { REDUCE.push([sheet, i, r.cssText]); sheet.deleteRule(i); }
        }
      }
      return;
    }
    CB.motion.reduced(null);
    for (const [sheet, i, text] of REDUCE.reverse()) sheet.insertRule(text, i);
    REDUCE.length = 0;
  }
  const PULSES = ['cb-pulse', 'ld-turn', 'st-pulse'];
  const moving = (root = document) => (root === document ? document.getAnimations() : root.getAnimations({ subtree: true })).filter(a => !PULSES.includes(a.animationName));
  const ms = a => Math.round(a.effect.getTiming().duration);
  const times = el => (el ? el.getAnimations().map(ms).sort((x, y) => x - y) : 'not on the page');
  const settle = async () => { for (const a of document.getAnimations()) if (a.effect.getTiming().iterations !== Infinity) a.finish(); await sleep(40); };

  const ROW1 = ['today', 'board', 'queue', 'mode', 'search', 'devenv'];
  // Stopped keeps its place at 0, off (w127b: never hidden by state)
  const CHIPS = ['waiting', 'stopped', 'working'];

  // ---- a show asked before the profile is in, as a page might before GET /api/profile answers,
  // waits for it: the frame is built once, of the profile's tabs and words
  async function beforeTheProfile() {
    motionOn(true);
    HELD = [];
    const profile = wbprofile.get();
    wbprofile.reset();
    CB.dash.show();
    check('a show asked before the profile is in draws nothing yet', [$('#dash').classList.contains('hidden'), !!$('#dash .bd-tabs')], [true, false]);
    wbprofile.set(profile);
    CB.emit('profile');
    settleDraws();
    check('the profile in, the Dashboard shows, its tabs the profile\'s, the Queue among them',
      [$('#dash').classList.contains('hidden'), [...document.querySelectorAll('#dash .bd-tab')].map(e => e.dataset.view)], [false, ['today', 'board', 'queue']]);
    CB.dash.setView('board');
    await firstWait();
    await upon(() => $('#host .bcard') && $('.bd-chip[data-state="working"]'));
    check('MO-board: the Board\'s first paint, motion on, moves nothing but the working pulse', [moving().map(a => a.animationName || a.effect.target.className), document.getAnimations().some(a => a.animationName === 'cb-pulse')], [[], true]);
    await settle();
    motionOn(false);
  }

  // ---- the one answer state (G-02): before its first poll answers the Board draws nothing for 300ms,
  // then two skeleton rows a lane, capped at six, and at 3s "Still loading…" under them, never an empty
  // board, a lane's empty words or "Loading…"; a failed first poll says Can't load the board. with the
  // server's words and Try again, which asks once more. HELD holds the polls; the last one answers.
  async function firstWait() {
    const secs = () => $('#dash .bd-secs');
    const seen = () => ({ sk: secs().querySelectorAll('.pa-sk').length, still: secs().querySelectorAll('.pa-still').length,
      emptyWords: document.querySelectorAll('#dash .lane-empty, #dash .bd-blank').length, msg: $('#dash .bd-msg').classList.contains('hidden') ? '' : $('#dash .bd-msg').textContent });
    await until(() => HELD.length === 1);
    check('G-02: the Board asked, under 300ms: nothing drawn yet, and CB.dash.answered() says not yet', [seen(), CB.dash.answered()], [{ sk: 0, still: 0, emptyWords: 0, msg: '' }, false]);
    await sleep(400);
    check('G-02: at 400ms, two skeleton rows a lane, six, and no empty board or lane', seen(), { sk: 6, still: 0, emptyWords: 0, msg: '' });
    await sleep(2800);
    check('G-02: at 3.2s, "Still loading…" under the skeleton', [seen().sk, [...secs().querySelectorAll('.pa-still')].map(e => e.textContent)], [6, ['Still loading…']]);
    HELD.shift().fail('boom');
    await until(() => secs().querySelector('.pa-err'));
    const err = secs().querySelector('.pa-err');
    check('G-02: a first poll answered 500 boom: Can\'t load the board., the server\'s words, Try again, no skeleton',
      [err.querySelector('.l1 b').textContent, err.querySelector('.why').textContent, !!err.querySelector('[data-pa="retry"]'), seen().sk], ["Can't load the board.", 'boom', true, 0]);
    const asks = ASKS;
    err.querySelector('[data-pa="retry"]').click();
    await until(() => HELD.length === 1);
    check('G-02: Try again asks once more, the board back to its wait', [ASKS - asks, !!secs().querySelector('.pa-err')], [1, false]);
    HELD.shift().ok();
    HELD = null;
  }

  async function board() {
    CB.dash.show();
    CB.dash.setView('board');
    CB.dash.refresh();
    await until(() => $('.bd-chip[data-state="working"]') && $('.bd-chip.jira') && $('.bd-refresh .bd-when'));
    check('the Board\'s header repeats no lane: its chips are the states and Jira, and Refresh says its own age',
      [[...document.querySelectorAll('.bd-chips .bd-chip')].map(e => e.dataset.state), !!$('.bd-stage'), document.querySelectorAll('.bd-when').length, /^Refresh \S+/.test($('.bd-refresh').innerText.replace(/\s+/g, ' ').trim())],
      [CHIPS, false, 1, true]);
    {
      // W117 C7: a lane head is no state, so Ready to Ship, Released and Done have the neutral mark every
      // lane has; and a chip at 0 has no colour, its dot neutral ("0 working" no blue)
      const grey = el => { const m = /rgba?\((\d+), (\d+), (\d+)/.exec(getComputedStyle(el).backgroundColor); return !!m && m[1] === m[2] && m[2] === m[3]; };
      const marks = ['merged', 'staging', 'done'].map(l => { const m = $(`.bd-col[data-lane="${l}"] .lane-mark`); return [l, !!m && grey(m)]; });
      // a chip at 0 of each state, beside the Board's own (the fixture has none at 0 here), as filterChip draws one
      const zero = state => { const c = document.createElement('button'); c.className = 'bd-chip zero'; c.disabled = true; c.innerHTML = `<span class="cb-dot" data-state="${state}"></span><span>0</span>`; $('.bd-chips').append(c); const g = grey(c.firstChild); c.remove(); return [state, g]; };
      check('W117 C7: the Ready to Ship, Released and Done lane heads are neutral, and a chip at 0 has no colour',
        [marks, ['waiting', 'stopped', 'working'].map(zero)], [[['merged', true], ['staging', true], ['done', true]], [['waiting', true], ['stopped', true], ['working', true]]]);
    }
    // r25: Today is Home's; the Dashboard keeps no dead host, badge or host getter of its own for it
    check('no #dashToday, .bd-today or Today badge is left, and CB.dash has no todayHost',
      [!!document.getElementById('dashToday'), document.querySelectorAll('#dash .bd-today, #dash .bd-today-wait, #bdTabToday .bd-tab-badge').length, 'todayHost' in CB.dash, $('#bdTabToday') && $('#bdTabToday').hasAttribute('aria-controls')],
      [false, 0, false, false]);
    {
      // walkthrough #3: Refresh keeps the keyboard through its run: aria-disabled while it runs, never disabled
      const realPost = window.fetch;
      let release;
      window.fetch = (url, o = {}) => (String(url).includes('dashboard/refresh') ? new Promise(r => { release = () => r(new Response(JSON.stringify({ refresh: { running: false } }), { status: 200, headers: { 'Content-Type': 'application/json' } })); }) : realPost(url, o));
      const btn = $('.bd-refresh');
      btn.focus();
      btn.click();
      await sleep(60);
      const during = [document.activeElement && document.activeElement.classList.contains('bd-refresh'), $('.bd-refresh').disabled, $('.bd-refresh').getAttribute('aria-disabled')];
      if (release) release();
      window.fetch = realPost;
      await until(() => !$('.bd-refresh[aria-disabled]'), 3000);
      check('walkthrough #3: Refresh, pressed from the keyboard, keeps the focus while it runs (aria-disabled, not disabled) and after',
        [during, document.activeElement && document.activeElement.classList.contains('bd-refresh')], [[true, false, 'true'], true]);
    }
    {
      // walkthrough #8: a card the keyboard lands on comes whole into view, 12px clear of the board's left edge
      const box = $('.bd-secs'), was = $('#host').style.width;
      width(900); window.resized && window.resized(); await sleep(60);
      const card = [...document.querySelectorAll('#host .ep-col[data-lane="todo"] .bcard')].find(k => k.getClientRects().length) || $('#host .bcard');
      box.scrollLeft = 0;
      const left0 = card.getBoundingClientRect().left - box.getBoundingClientRect().left;
      box.scrollLeft = Math.max(0, Math.round(left0 + 30));
      card.focus({ preventScroll: true });
      await sleep(30);
      const br = box.getBoundingClientRect(), cr = card.getBoundingClientRect();
      check('walkthrough #8: focused while half past the board\'s left edge, a card scrolls whole into view', [box.scrollLeft < left0 + 30, cr.left >= br.left - 0.5, cr.right <= br.right + 0.5], [true, true, true]);
      card.blur();
      $('#host').style.width = was; window.resized && window.resized(); await sleep(60);
    }
    {
      // walkthrough #9: a card is one Tab stop: nothing in it is in the Tab order
      const inner = [...document.querySelectorAll('#host .bcard')].flatMap(c => [...c.querySelectorAll('button, a[href], [tabindex]')]).filter(n => n.tabIndex >= 0);
      check('walkthrough #9: a card is one Tab stop: its ⋯, chips and links take the mouse, not Tab', [document.querySelectorAll('#host .bcard').length > 0, inner.map(n => n.className)], [true, []]);
    }
    {
      // Z5-17: out of reach over a board it read, the Board says so in Home's one-line band with Try again, not the panes' tall block
      const realApi = window.api;
      window.api = (path, ...rest) => (path === 'dashboard' ? Promise.reject(new TypeError('Failed to fetch')) : realApi(path, ...rest));
      CB.dash.refresh();
      await until(() => $('.bd-msg:not(.hidden) .bd-down'), 3000);
      const band = $('.bd-msg .bd-down'), retry = band && band.querySelector('[data-pa="retry"]');
      check('Z5-17: unreachable over a drawn board: one line of connutil\'s words and Try again, no block, the cards kept',
        [!!band, band && band.querySelector('span').textContent, retry && retry.textContent, band && Math.round(band.getBoundingClientRect().height) <= 32, document.querySelectorAll('.bd-msg .pa-down, .bd-msg .pa-state').length, document.querySelectorAll('#host .bcard').length > 0],
        [true, connutil.line({ down: true }), 'Try again', true, 0, true]);
      window.api = realApi;
      retry && retry.click();
      await until(() => $('.bd-msg').classList.contains('hidden'), 3000);
      check('Z5-17: Try again reads the board again and the band goes', !!$('.bd-msg:not(.hidden) .bd-down'), false);
    }
  }

  // ---- a laptop's board: the chips on a second row, every one whole and in its full words
  async function laptop() {
    width(1240);
    const l = layout();
    check('on a 1280px laptop the chips take a second row, under the tabs, search, dev env and refresh lines and buttons',
      l.rows, [[...ROW1, 'refresh', 'ask'], [...CHIPS, 'jira']]);
    check('on a 1280px laptop no part covers another, is clipped or reaches past the header, every chip takes a click, the drawer under both rows', fit(l), clean);
    for (const sel of ['.bd-chip[data-state="working"]']) {
      press(sel);
      const p = layout(), count = $('.bd-filter'), last = $('.bd-chip[data-state="working"]');
      check(`with ${sel} pressed the count follows the chips on their row, over nothing`, {
        rows: p.rows, ...fit(p), count: /^\d+ of \d+ cards$/.test(count.textContent.trim()), after: count.getBoundingClientRect().left > last.getBoundingClientRect().right,
      }, { rows: [[...ROW1, 'refresh', 'ask'], [...CHIPS, 'count', 'jira']], ...clean, count: true, after: true });
      press(sel);
    }
  }

  // ---- other widths of two rows: the user's 1512px laptop, a narrow window, a wide screen's board
  // short of one row
  async function twoRows() {
    for (const [w, row1, label] of [[1472, [...ROW1, 'refresh', 'ask'], 'a 1512px laptop'], [900, [...ROW1, 'refresh', 'ask'], 'a 900px board'],
      [1799, [...ROW1, 'refresh', 'ask'], 'a 1799px board']]) {
      width(w);
      for (const sel of ['', '.bd-chip[data-state="waiting"]']) {
        if (sel) press(sel);
        const l = layout();
        check(`on ${label}${sel ? ' with ' + sel + ' pressed' : ''} the chips take a second row, none covered, clipped or past the header`,
          { rows: l.rows, ...fit(l) }, { rows: [row1, [...CHIPS, ...(sel ? ['count'] : []), 'jira']], ...clean });
        if (sel) press(sel);
      }
    }
    width(900);
    check('a 900px board gives the state chips and the Jira chip their numbers alone, and Refresh no age',
      [[...document.querySelectorAll('.bd-chip[data-state], .bd-chip.jira')].map(shown), getComputedStyle($('.bd-when')).display],
      [[['3'], ['0'], ['3'], ['2 in Jira']], 'none']);
  }

  // ---- a wide screen's board: one row of 48px holds it all
  async function oneRow() {
    for (const w of [1800, 2560]) {
      width(w);
      for (const sel of ['', '.bd-chip[data-state="working"]']) {
        if (sel) press(sel);
        const l = layout();
        check(`a ${w}px board holds the header in one row of 48px${sel ? ', a chip pressed' : ''}, nothing covered, clipped or past it`,
          { rows: l.rows, height: l.height, ...fit(l) },
          { rows: [['today', 'board', 'queue', 'mode', 'search', ...CHIPS, ...(sel ? ['count'] : []), 'jira', 'devenv', 'refresh', 'ask'], []], height: 48, ...clean });
        if (sel) press(sel);
      }
    }
  }

  // ---- the Board's modes: the switch leads the header in words on a laptop, its icons alone on a
  // 900px board; Review hides the chips, the search box and Clean up and shows the review board's
  // host in place of the sections, one row of 48px, the Board tab saying the mode, which the store
  // keeps and Today leaves alone; Implementation brings the chips back
  // ---- r20 rulings: a ticket's drawer is the Implementation board's. Review closes it; details asked
  // from outside the ticket's workspace while Review shows switch the Board to Implementation and open
  // the drawer there, never refusing
  async function drawerModes() {
    CB.dash.setBoardMode('implementation');
    await sleep(60);
    CB.dash.details('SBX-12');
    await until(() => $('.dd:not(.hidden)'));
    const before = !!$('.dd:not(.hidden)');
    CB.dash.setBoardMode('review');
    await sleep(80);
    check('r20: a ticket\'s drawer closes when the Board switches to Review', [before, !!$('.dd:not(.hidden)'), CB.dash.boardMode()], [true, false, 'review']);
    CB.dash.details('SBX-12');
    await until(() => $('.dd:not(.hidden)'));
    check('r20: details asked while Review shows switch the Board to Implementation and open the drawer there',
      [CB.dash.boardMode(), !!$('.dd:not(.hidden)'), $('.dd:not(.hidden)') && $('.dd:not(.hidden)').getAttribute('aria-label'), !!$('.bd-secs').getClientRects().length], ['implementation', true, 'SBX-12 details', true]);
    $('.dd:not(.hidden) .dd-close').click();
    await until(() => !$('.dd:not(.hidden)'));
  }

  async function modes() {
    const opts = () => [...document.querySelectorAll('.bd-mode-opt')].map(b => [b.dataset.mode, b.getAttribute('aria-checked'),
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
    motionOn(true);
    CB.dash.setBoardMode('implementation');
    const fades = $('#dashBoard').getAnimations().filter(a => 'opacity' in a.effect.getKeyframes()[0]).map(a => a.effect.getTiming().duration);
    check('Implementation brings the sections and the chips back', [state().sections, state().chips, store.get('board.mode', '')], [true, true, 'implementation']);
    CB.dash.setBoardMode('review');
    const rbFades = $('#dashReviewBoard').getAnimations().filter(a => 'opacity' in a.effect.getKeyframes()[0]).map(a => a.effect.getTiming().duration);
    check('Z5-12: a switch of modes fades the board\'s body in over --motion-page (220ms), either way', [fades, rbFades], [[220], [220]]);
    await settle();
    motionOn(false);
    CB.dash.setBoardMode('implementation');
    // the switch stays put as you press it: Implementation's first row sits where Review's one row does,
    // at every width, with the view tabs drawn and with the app's top tabs in their place (shell.css)
    const topTabs = document.createElement('style');
    topTabs.textContent = '#host .bd-tabs { display: none; }';
    const rowOf = mode => {
      CB.dash.setBoardMode(mode);
      const out = [];
      for (const tabs of [true, false]) {
        if (tabs) topTabs.remove(); else document.head.append(topTabs);
        for (const w of [900, 1240, 1472, 1799, 1900]) {
          width(w);
          const ht = head().getBoundingClientRect().top;
          out.push(`${tabs ? 'tabs' : 'top tabs'} ${w}: ` + ['.bd-mode-opt', '.bd-ask'].map(s => Math.round($(s).getBoundingClientRect().top - ht)).join(' '));
        }
      }
      topTabs.remove();
      return out;
    };
    check('the mode switch and Ask a question sit at the same height in Implementation and in Review, the tabs drawn or not', rowOf('implementation'), rowOf('review'));
    CB.dash.setBoardMode('implementation');
  }

  // ---- Today on a laptop: no chips, so one row of 48px, the drawer under it
  async function today() {
    width(1240);
    CB.dash.setView('today');
    const l = layout();
    check('on a 1280px laptop Today\'s header, which has no chips, is one row of 48px, the drawer under it',
      { rows: l.rows, height: l.height, ...fit(l) }, { rows: [['today', 'board', 'queue', 'devenv', 'refresh', 'ask'], []], height: 48, ...clean });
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

  // ---- the Board's sections on a laptop: what is in flight first and a backlog folded to a line,
  // ten lanes with no sideways scroll, and a card's details beside the lanes: the status once, the
  // tabs before the fields
  // ---- what a pointer aims at on the Board is at least 24px each way
  async function targets() {
    // a ticket awaiting review in its workspace with a PR, and a To Do lane past its cap, so every target is on the page
    const keep = JSON.stringify(DASHBOARD), await14 = DASHBOARD.tickets.find(t => t.key === 'SBX-14');
    Object.assign(await14, { space: { path: '/tmp/sbx-14', exists: true }, repos: [{ name: 'api', branch: 'me/SBX-14', pr: { url: 'https://github.com/acme/api/pull/14', number: 14, state: 'OPEN', ci: 'green' } }] });
    for (let i = 1; i <= 8; i++) DASHBOARD.todo.issues.push({ key: 'SBX-90' + i, summary: 'Backlog ' + i, type: 'Story', status: 'To Do', category: 'new', mine: true, onBoard: false, parent: null });
    const LONG_KEY = 'nt-a-very-long-name-for-a-piece-of-work-that-no-card-can-fit';
    DASHBOARD.tickets.push({ ...ticket(LONG_KEY, 'research', ''), noTicket: true, jiraUrl: null });
    // SBX-12 is in Implementing while its workspace is at Review; SBX-13, in Verifying, has a workspace at QA
    const invKept = CB.inventory, staged = (key, cur) => { const t = DASHBOARD.tickets.find(x => x.key === key); t.space = { path: '/tmp/' + key, exists: true }; return ['/tmp/' + key, { key, ticket: true, stage: { steps: ['Research', 'Plan', 'Implement', 'QA', 'Review', 'Ship'].map(label => ({ label, cur: label === cur, done: false })) } }]; };
    const inv = new Map([staged('SBX-12', 'Review'), staged('SBX-13', 'QA')]);
    CB.inventory = { ...(invKept || {}), get: path => inv.get(path) || null };
    width(2400); resized();
    CB.dash.refresh();
    await until(() => !!document.querySelector('#host button.lane-more') && !!document.querySelector('#host button.dk-st'), 3000);
    const stepOn = key => { const c = document.querySelector(`#host .bcard[data-id="t:${key}"] .bc-step`); return c ? [c.textContent, c.title] : null; };
    check('a card whose workspace is at another stage than its lane says the stage; one that agrees says nothing',
      [stepOn('SBX-12'), stepOn('SBX-13')], [['Review', 'Its workspace is at Review; the lane (Implementing) is its ticket\'s status'], null]);
    CB.inventory = invKept;
    // a key stays on one line: a Jira key whole, a no-ticket key too long for its card ending in an ellipsis inside it
    const keyBoxes = [...document.querySelectorAll('#host .bcard .bc-key')].filter(k => k.getClientRects().length), longKey = keyBoxes.find(k => k.textContent === LONG_KEY);
    const lineOf = k => parseFloat(getComputedStyle(k).lineHeight) || 18;
    check('no card key wraps; a Jira key is whole and a long no-ticket key is cut with an ellipsis inside its card',
      [keyBoxes.filter(k => k.getBoundingClientRect().height > lineOf(k) * 1.5).map(k => k.textContent), keyBoxes.filter(k => k !== longKey && k.scrollWidth > k.clientWidth + 1).map(k => k.textContent),
        !!longKey && longKey.scrollWidth > longKey.clientWidth, !!longKey && longKey.getBoundingClientRect().right <= longKey.closest('.bcard').getBoundingClientRect().right, !!longKey && longKey.title.startsWith(LONG_KEY)],
      [[], [], true, true, true]);
    check('W118a: a no-ticket key too long for its card is cut where a word ends ("nt-make-the-csv-…", not "nt-make-the-csv-e…")',
      longKey ? await WORDCUT.fill($('#dash'), longKey, LONG_KEY) : 'no long key', { wclip: true, mid: [], cut: true });
    const small = [];
    for (const sel of ['.bc-more', '.lane-add', '.lane-more', '.bf-pr', '.bc-pill']) {
      const e = [...document.querySelectorAll('#host ' + sel)].find(x => x.getClientRects().length);
      if (!e) { if (!/lane-add|bc-pill/.test(sel)) small.push(sel + ' not on the page'); continue; }
      const r = e.getBoundingClientRect(), icon = /more|fold|add/.test(sel);
      if (r.height < 24 || (icon && r.width < 24)) small.push(`${sel} ${Math.round(r.width)}x${Math.round(r.height)}`);
    }
    check('the Board\'s icon buttons, card chips and a cell\'s "+N more" are 24px targets', small, []);
    const unhit = [...document.querySelectorAll('#host button.dk-st, #host button.lane-older, #host button.bf-walk, #host button.bf-devenv, #host button.bf-flag')].filter(b => !b.classList.contains('hit')).map(b => b.className);
    check('a card\'s small chips and Show older take clicks 24px high', unhit, []);
    // a click 2px above or below the drawn chip still lands on it
    const reached = {};
    for (const sel of ['button.dk-st']) {
      const e = [...document.querySelectorAll('#host ' + sel)].find(x => x.getClientRects().length);
      if (!e) { reached[sel] = 'not on the page'; continue; }
      e.scrollIntoView({ block: 'center' });
      const r = e.getBoundingClientRect(), x = r.left + r.width / 2, at = y => { const hit = document.elementFromPoint(x, y); return !!hit && (hit === e || e.contains(hit)); };
      reached[sel] = [r.height < 24, at(r.top - 2), at(r.bottom + 1.5)];
    }
    check('the dock\'s state chip takes a click just outside what is drawn', reached, { 'button.dk-st': [true, true, true] });
    check('r21: no card carries the Review hand-off button: its dock\'s chip says the state and a click on the card opens it', document.querySelectorAll('#host .bcard .bf-rev').length, 0);
    // G-34: the walkthrough mark on a dock with no PR, and the lanes' resize grips, take clicks 24px across
    Object.assign(DASHBOARD.tickets.find(t => t.key === 'SBX-14'), { walkthrough: 'ready', space: { exists: true, path: '/tmp/SBX-14' }, repos: [] });
    CB.dash.refresh();
    await until(() => $('#host .bcard[data-id="t:SBX-14"] button.bf-walk'), 2000);
    const walk = $('#host .bcard[data-id="t:SBX-14"] button.bf-walk');
    const lands = (e, x, y) => { const hit = document.elementFromPoint(x, y); return !!hit && (hit === e || e.contains(hit)); };
    let walkReach = 'not on the page';
    if (walk) {
      walk.scrollIntoView({ block: 'center' });
      const r = walk.getBoundingClientRect(), x = r.left + r.width / 2;
      walkReach = [Math.round(r.height), lands(walk, x, r.top - 2.5), lands(walk, x, r.bottom + 2.5)];
    }
    check('G-34: the walkthrough mark is drawn 18px yet a click 2.5px above or below it still lands on it, the dock no longer covering its square', walkReach, [18, true, true]);
    const grips = [...document.querySelectorAll('#host .bd-col-grip')].filter(g => g.getClientRects().length).slice(0, 3);
    const gripReach = grips.map(g => {
      g.scrollIntoView({ block: 'nearest', inline: 'center' });
      const r = g.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
      return [Math.round(r.width), Math.round(r.height) >= 24, lands(g, x - 11, y), lands(g, x + 11, y), getComputedStyle(g, '::after').width];
    });
    check('G-34: a lane\'s resize grip keeps its 2px line in an 8px box, yet takes clicks 11px either side of its middle (24px across) and the header\'s height',
      [gripReach.length, gripReach.every(g => JSON.stringify(g) === JSON.stringify([8, true, true, true, '2px']))], [3, true]);
    Object.assign(DASHBOARD, JSON.parse(keep));
    CB.dash.refresh();
    await sleep(120);
    const opt = document.querySelector('.bd-mode-opt'), reach = opt ? getComputedStyle(opt, '::after') : null;
    check('a mode option keeps its 22px in the bar and takes clicks 24px high', [!!opt && opt.classList.contains('hit'), !!reach && parseFloat(reach.height) >= 24], [true, true]);
    // a card's hover card never outlives the Board: a top tab taking its place closes it
    const kept = CB.hoverCards, closed = [];
    CB.hoverCards = { attach() {}, cancel() { closed.push('cancel'); }, closeAll() { closed.push('closeAll'); } };
    CB.emit('tab', { id: 'envs', via: 'api' });
    CB.hoverCards = kept;
    check('a top tab showing closes the Board\'s hover card and any waiting to show', closed, ['cancel', 'closeAll']);
  }

  async function fitting() {
    const keep = JSON.stringify(DASHBOARD), real = window.api;
    window.api = async path => (path === 'dashboard' ? real(path) : path === 'prs' ? [] : {});
    const epic = (key, summary) => ({ key, summary, type: 'Epic', status: 'To Do', category: 'new', parent: null });
    const later = epic('SBX-100', 'Later'), flight = epic('SBX-300', 'In flight');
    DASHBOARD.todo.issues.push(later, flight);
    DASHBOARD.epics = [{ ...later, url: 'https://jira.example.test/browse/SBX-100', total: 3, done: 0, fetched: ago(1), children: [1, 2, 3].map(i => ({ key: 'SBX-10' + i, summary: 'Later ' + i, type: 'Story', status: 'To Do', category: 'new', mine: true, onBoard: false, parent: later })) },
      { ...flight, total: 4, done: 1, fetched: ago(1), children: [] }];
    for (const t of DASHBOARD.tickets) if (t.key === 'SBX-12' || t.key === 'SBX-15') t.parent = flight;
    CB.dash.refresh();
    await until(() => $('.ep-sec[data-sec="SBX-100"]') && $('.ep-sec[data-sec="SBX-300"]'));
    const secs = () => [...document.querySelectorAll('.ep-sec')];
    const counted = sec => [...document.querySelectorAll(`.ep-sec[data-sec="${sec}"] .ep-names > .bd-col`)].filter(c => +c.querySelector('.lane-count').textContent).map(c => c.dataset.lane + ' ' + c.querySelector('.lane-count').textContent);
    check('the lanes: the epic in flight first, then the cards of no epic, the backlog last, collapsed to its header, its counts under the columns',
      [secs().map(e => [e.dataset.sec, e.classList.contains('folded')]), counted('SBX-100'), $('.ep-sec[data-sec="SBX-100"] .ep-cols').children.length, !!$('.ep-sec[data-sec="SBX-100"] .ep-held')],
      [[['SBX-300', false], ['', false], ['SBX-100', true]], ['todo 3'], 0, false]);
    check('Z8-16: each section is a heading (h2, the epic or No epic) and each of its columns one under it (h3), drawn nowhere',
      [secs().map(e => (e.querySelector('.ep-head > h2.sr-only') || {}).textContent), [...$('.ep-sec[data-sec="SBX-300"]').querySelectorAll('.ep-names > .bd-col > h3.sr-only')].map(x => x.textContent).slice(0, 2), Math.round($('.ep-head > h2.sr-only').getBoundingClientRect().width)],
      [['SBX-300: ' + ($('.ep-sec[data-sec="SBX-300"] .ep-sum') || {}).textContent, 'No epic', 'SBX-100: ' + ($('.ep-sec[data-sec="SBX-100"] .ep-sum') || {}).textContent], [...$('.ep-sec[data-sec="SBX-300"]').querySelectorAll('.ep-names > .bd-col .lane-name')].map(x => x.textContent).slice(0, 2), 1]);
    check('a lane head\'s Jira link is a 24px target', Math.round($('.ep-sec[data-sec="SBX-100"] .ep-jira').getBoundingClientRect().height) >= 24, true);
    check('a column\'s head says what the lane means', $('.ep-sec:not(.folded) .bd-col[data-lane="awaiting-review"] .lane-name').title.split('\n')[1],
      'The agent is done and waits for you: look over the change, then open its pull requests.');
    // a card's footer stays inside its card: the key whole, the marks in words, wrapped under it at need
    const spills = [...document.querySelectorAll('.bcard')].filter(c => { const r = c.getBoundingClientRect(); return [...c.querySelectorAll('.bc-key, .bc-marks > *, .dk-st')].some(e => e.getBoundingClientRect().right > r.right + 0.5 || e.scrollWidth > e.clientWidth + 1); });
    check('no card\'s key is cut and no mark hangs off its card; the dock says its state in words',
      [spills.map(c => c.dataset.id), $('.bcard[data-id="t:SBX-12"] .dk-st .dk-w').textContent], [[], 'Asks you']);
    // a sandbox as the ledger has one: three builds, their commits recorded at 8, 8 and 7 characters
    DASHBOARD.tickets.find(t => t.key === 'SBX-12').sandbox = { id: 'sv-ab12cd3', state: 'created', label: 'full', expires: ago(-6 * 1440), url: 'https://sv-ab12cd3-web.example.test',
      deployed: [{ app: 'api', commit: 'b92df515 + uncommitted', at: ago(60) }, { app: 'web', commit: 'd882dfe4 + uncommitted', at: ago(50) }, { app: 'worker', commit: '3bf156c + uncommitted', at: ago(40) }] };
    DASHBOARD.tickets.find(t => t.key === 'SBX-12').autoClean = { blocked: 'web: uncommitted changes', at: ago(5) };
    CB.dash.refresh();
    await sleep(120);
    check('r21: a blocked auto-clean is no flag on a dock card: below Asks you it shows only on hover, the dock keeping its one state',
      [!!$('.bcard[data-id="t:SBX-12"] .bf-flag[data-note]'), $('.bcard[data-id="t:SBX-12"] .dk-st').textContent], [false, 'Asks you']);
    $('.bcard[data-id="t:SBX-12"] .bc-title').click();
    await until(() => $('.dd:not(.hidden) .dd-tab'));
    await until(() => $('.dd:not(.hidden) .dd-runs'));
    const runs = $('.dd:not(.hidden) .dd-runs'), sbx = runs.parentElement;
    check('the details\' sandbox: its builds on their own line, one hash length, no separator left at a line\'s end',
      [runs.textContent, getComputedStyle(runs).display, sbx.innerText.split('\n').filter(l => /^\s*·|·\s*$/.test(l))],
      ['Runs api b92df51 + uncommitted, web d882dfe + uncommitted, worker 3bf156c + uncommitted', 'block', []]);
    resized(); await sleep(120);
    const dd = $('.dd:not(.hidden)'), box = $('.bd-secs');
    $('.bcard[data-id="t:SBX-12"]').scrollIntoView({ block: 'nearest', inline: 'nearest' });
    const card = $('.bcard[data-id="t:SBX-12"]').getBoundingClientRect();
    check('a card\'s details: the head, then the tabs, then the fields; the status once, in the head',
      [[...dd.children].filter(e => !e.classList.contains('dd-grip')).map(e => e.className.split(' ')[0]), [...dd.querySelectorAll('.dd-head .dash-chip')].map(e => e.textContent.trim()),
        /(^|\n)\s*Status\b/.test(dd.querySelector('.dd-body').innerText), [...dd.querySelectorAll('.dd-tab')].map(e => e.textContent.trim())[0]],
      [['dd-head', 'dd-tabs', 'dd-body'], ['Implementing'], false, 'Details']);
    check('the details stand beside the lanes, covering none, the card they are of in sight',
      [Math.round(box.getBoundingClientRect().right) <= Math.round(dd.getBoundingClientRect().left), card.width > 100 && card.right <= dd.getBoundingClientRect().left], [true, true]);
    $('.dd:not(.hidden) .dd-close').click();
    await until(() => !$('.dd:not(.hidden)'));
    // ---- a backlog epic opened: its cards one under another in To Do, in the columns every lane shares; its empty cells say nothing
    width(2560); resized();
    $('.ep-sec[data-sec="SBX-100"] .ep-fold').click();
    await until(() => $('.ep-sec[data-sec="SBX-100"] .ep-col'));
    await sleep(80);
    const held = [...$('.ep-sec[data-sec="SBX-100"]').querySelectorAll('.ep-col')], todoCards = [...held.find(c => c.dataset.lane === 'todo').querySelectorAll('.bcard')];
    const xs = sec => [...$(`.ep-sec[data-sec="${sec}"] .ep-cols`).children].map(c => Math.round(c.getBoundingClientRect().left) + '+' + Math.round(c.getBoundingClientRect().width)).join(' ');
    check('a backlog epic opened shows its cards one under another in its To Do cell, in the columns of the other lanes, its empty cells no words (a folded strip only its column\'s name)',
      [todoCards.length, new Set(todoCards.map(c => Math.round(c.getBoundingClientRect().left))).size, xs('SBX-100') === xs('SBX-300'), held.filter(c => !c.querySelector('.bcard') && !c.classList.contains('folded')).map(c => c.innerText.trim()).filter(Boolean)],
      [3, 1, true, []]);
    store.set('board.openedEpics', []);
    width(1400); resized(); await sleep(60);
    // ---- a board with tickets, none done: Done, empty in every lane, folds and says nothing
    const doneKept = DASHBOARD.tickets;
    DASHBOARD.tickets = doneKept.filter(t => !['merged', 'done'].includes(t.status));
    width(2560); resized();
    CB.dash.refresh();
    await until(() => !$('.bcard[data-id="t:SBX-25"]'));
    await sleep(60);
    check('with nothing done in any lane, Done folds in every lane, and no cell has words of its own',
      [$('.bd-col[data-lane="done"]').classList.contains('folded'), [...document.querySelectorAll('#host .ep-col[data-lane="done"]')].every(c => c.classList.contains('folded')), [...document.querySelectorAll('#host .lane-empty')].length],
      [true, true, 0]);
    DASHBOARD.tickets = doneKept;
    width(1400); resized();
    // ---- a new user's board: what it is for and one way to fill it, no zeros
    Object.assign(DASHBOARD, { tickets: [], sessions: [], epics: [], todo: { ok: true, checked: ago(1), issues: [] }, untracked: null });
    CB.dash.refresh();
    await until(() => $('.bd-blank'));
    check('an empty board says what it is and offers Add a ticket…, with no lanes, no column heads and no zero counters',
      [$('.bd-blank-line').textContent, $('.bd-blank .tbtn') && $('.bd-blank .tbtn').textContent, document.querySelectorAll('.ep-col, .bd-col').length, document.querySelectorAll('.bd-chips .bd-chip').length, !!$('.bd-cleanup')],
      ['The Board shows your tickets as cards, lane by lane, from To Do to Done.', 'Add a ticket…', 0, 0, false]);
    check('G-02: CB.dash.answered() once a poll answered, and an empty answer draws no skeleton', [CB.dash.answered(), document.querySelectorAll('#dash .pa-sk:not(.bd-host-wait *), #dash .pa-still').length], [true, 0]);
    // with no ticket tool the one action is Connect Jira… while Jira is not connected, and none once it is
    const profile = wbprofile.get(), forms = [];
    CB.setup = { jiraForm: () => forms.push('jira') };
    const blankWith = async features => {
      wbprofile.set({ ...profile, features: { ...profile.features, ...features } });
      DASHBOARD.redraw = JSON.stringify(features); // the profile is no part of the board's signature: a change of data draws it anew
      CB.dash.refresh();
      await sleep(80);
      return [$('.bd-blank-line') && $('.bd-blank-line').textContent, [...document.querySelectorAll('.bd-blank button')].map(b => b.textContent)];
    };
    const line = 'The Board shows your tickets as cards, lane by lane, from To Do to Done.';
    check('a blank board with no ticket tool and no Jira offers Connect Jira… alone, which opens the Connect Jira dialog',
      [await blankWith({ ticketTool: false, jira: false }), ($('.bd-blank button').click(), forms)], [[line, ['Connect Jira…']], ['jira']]);
    check('a blank board with no ticket tool and Jira connected says its line alone', await blankWith({ ticketTool: false, jira: true }), [line, []]);
    wbprofile.set(profile);
    delete CB.setup;
    delete DASHBOARD.redraw;
    Object.assign(DASHBOARD, JSON.parse(keep));
    window.api = real;
    CB.dash.refresh();
    await until(() => !$('.ep-sec[data-sec="SBX-100"]'));
    resized();
  }

  // ---- a drop starts a To Do issue: on a working lane it opens Start session on the ticket, the lane
  // picking the button the keyboard has and Enter runs (Research only on Research, Start session on the
  // others), every option still the dialog's; Cancel and Esc leave the card where it was, nothing sent; a
  // start's card waits in To Do, dimmed and turning; the card's Move to does the same from the keyboard;
  // a lane that cannot start it says why
  async function dragStart() {
    const realFetch = window.fetch, keepWs = CB.ws, keepTerm = CB.term, keepMenu = window.showMenu, sent = [], opened = [], menus = [];
    window.fetch = async (url, o = {}) => {
      if ((o.method || 'GET') === 'GET') return realFetch(url, o);
      const path = String(url).replace(/^\/api\//, '').replace(/\?.*$/, ''), body = o.body ? JSON.parse(o.body) : null;
      sent.push([path, body]);
      if (path !== 'jira/start') return realFetch(url, o);
      return new Response(JSON.stringify({ name: body.key + '-1', key: body.key, workspace: '/ws/' + body.key, started: true }), { headers: { 'Content-Type': 'application/json' } });
    };
    CB.ws = { openTicket: (key, path) => opened.push([key, path]), open() {} };
    CB.term = { size: () => ({ cols: 120, rows: 32 }), show: name => opened.push([name]) };
    window.showMenu = (anchor, items) => menus.push(items);
    const keys = ['SBX-21', 'SBX-71', 'SBX-72', 'SBX-73', 'SBX-74', 'SBX-75', 'SBX-76', 'SBX-77'];
    DASHBOARD.todo.issues.push(...keys.map(key => ({ key, summary: 'Drag ' + key, type: 'Story', status: 'To Do', category: 'new' })));
    width(2560); resized();
    CB.dash.refresh();
    const card = key => $(`.bcard[data-id="j:${key}"]`), more = () => card('SBX-21').closest('.ep-col').querySelector('.lane-more');
    await upon(() => card('SBX-21'));
    if (more()) more().click(); // the To Do cell shows its cards whole
    await upon(() => keys.every(card));
    const place = key => { const c = card(key), col = c && c.closest('.ep-col'); return col ? [col.dataset.lane, [...col.querySelectorAll('.bcard')].map(x => x.dataset.id).indexOf(c.dataset.id)] : []; };
    const dlg = () => $('.modal.dash-start');
    const words = e => e.textContent.replace(/\s+/g, ' ').trim();
    const focused = () => { const a = document.activeElement; return !a ? '' : a.classList.contains('bcard') ? a.dataset.id : a.matches('.row-btns .btn') ? words(a) : a.className; };
    // primary is the dialog's action (CB.modal's mark, ⌘↵, the footer's last), then its other buttons
    const primary = () => (dlg() ? [...dlg().querySelectorAll('.row-btns .btn')].map(b => [words(b), b.dataset.wm, b.dataset.key || '']) : []);
    // inDlg is a part of the open dialog, else a stand-in that does nothing (the checks then say what is missing)
    const inDlg = sel => (dlg() && $(sel, dlg())) || Object.assign(document.createElement('button'), { className: 'missing' });
    const waits = key => [card(key).classList.contains('moving'), !!card(key).querySelector('.ld-spin'), card(key).draggable];
    const posted = path => sent.filter(([p]) => p === path).map(([, b]) => b);
    // drop drags a To Do card onto a lane of its section: what the lane said while it was over it, the
    // mark and the words in its head, then the drop
    async function drop(key, lane) {
      const c = card(key), dt = new DataTransfer(), to = c.closest('.ep-sec').querySelector(`.ep-col[data-lane="${lane}"]`);
      c.focus();
      c.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
      await upon(() => to.matches('.drop-ok, .drop-refused, .drop-no'), 8000, `${lane} marked for ${key}`);
      const r = to.getBoundingClientRect(), at = { bubbles: true, cancelable: true, dataTransfer: dt, clientX: r.left + 20, clientY: r.top + 30 };
      to.dispatchEvent(new DragEvent('dragover', at));
      const said = [to.classList.contains('drop-refused') ? 'refused' : to.classList.contains('drop-ok') ? 'ok' : 'no', (to.querySelector('.lane-head') || { dataset: {} }).dataset.drop || ''];
      to.dispatchEvent(new DragEvent('drop', at));
      c.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: dt }));
      return said;
    }
    const key = (name, target = document.activeElement, mods = {}) => target.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...mods }));
    // started waits for a start's request and its card's wait in To Do
    const started = async k => { await upon(() => posted('jira/start').some(b => b.key === k) && card(k) && card(k).classList.contains('moving'), 8000, `${k} started`); return posted('jira/start').find(b => b.key === k); };
    const same = b => b && { ...b, key: 'K' };
    TOASTS.length = 0;

    const before = place('SBX-21');
    let said = await drop('SBX-21', 'research');
    check('a To Do card over Research offers Research only…; dropped, Start session opens on its ticket, Research only its action (last, ⌘↵) and the button with the keyboard, Start session beside it',
      [said, !!dlg(), inDlg('.tk').value, primary(), focused()], [['ok', 'Research only…'], true, 'SBX-21', [['Cancel', 'cancel', 'Esc'], ['Start session', 'secondary', ''], ['Research only', 'action', '⌘↵']], 'Research only']);
    check('while it is open the card stays where it was in To Do, nothing sent, nothing said', [place('SBX-21'), sent.length, TOASTS.splice(0)], [before, 0, []]);
    check('every option stays the dialog\'s: Start session is there to press, the ticket field to change', [words(inDlg('.btn.ok')), inDlg('.btn.ok').disabled, inDlg('.tk').readOnly], ['Start session', false, false]);
    key('Escape');
    check('Esc closes it: the card where it was, the keyboard back on it, nothing sent, nothing waiting',
      [!!dlg(), place('SBX-21'), focused(), sent.length, waits('SBX-21'), $('#modalBack').classList.contains('hidden')], [false, before, 'j:SBX-21', 0, [false, false, true], true]);

    said = await drop('SBX-21', 'implementing');
    check('over Implementing it offers Start session…; dropped, Start session is its action, with the keyboard, Research only beside it',
      [said, inDlg('.tk').value, primary(), focused()], [['ok', 'Start session…'], 'SBX-21', [['Cancel', 'cancel', 'Esc'], ['Research only', 'secondary', ''], ['Start session', 'action', '⌘↵']], 'Start session']);
    inDlg('.btn.cancel').click();
    check('Cancel closes it the same: the card where it was, the keyboard back on it, nothing sent',
      [!!dlg(), place('SBX-21'), focused(), sent.length, waits('SBX-21')], [false, before, 'j:SBX-21', 0, [false, false, true]]);
    said = await drop('SBX-21', 'verifying');
    check('any other working lane is Start session\'s too', [said, primary(), focused()], [['ok', 'Start session…'], [['Cancel', 'cancel', 'Esc'], ['Research only', 'secondary', ''], ['Start session', 'action', '⌘↵']], 'Start session']);
    $('#modalBack').click();
    check('and a click beside it, with nothing picked, closes it as Cancel does', [!!dlg(), place('SBX-21'), sent.length], [false, before, 0]);

    // the requests: Enter runs the lane's button, the other button its own, each as the dialog sends it
    // from the card's own Start session…
    CB.dash.start('SBX-75');
    inDlg('.btn.research').click();
    const research = await started('SBX-75');
    CB.dash.start('SBX-76');
    inDlg('.btn.ok').click();
    const start = await started('SBX-76');
    check('the card\'s own Start session…: Research only sends stopAfter research, Start session none, the rest alike',
      [research.stopAfter, 'stopAfter' in start, JSON.stringify({ ...same(research), stopAfter: undefined }) === JSON.stringify({ ...same(start), stopAfter: undefined })], ['research', false, true]);
    await drop('SBX-71', 'research');
    key('Enter', inDlg('.tk'));
    check('Enter in a Research drop\'s dialog sends Research only\'s exact request', same(await started('SBX-71')), same(research));
    await drop('SBX-72', 'implementing');
    key('Enter', inDlg('.tk'));
    check('Enter in an Implementing drop\'s dialog sends Start session\'s exact request', same(await started('SBX-72')), same(start));
    await drop('SBX-77', 'research');
    key('Enter', inDlg('.extra'), { metaKey: true });
    check('⌘↵, from the instructions too, is Research only\'s there', same(await started('SBX-77')), same(research));
    await drop('SBX-73', 'research');
    inDlg('.btn.ok').click();
    check('a Research drop\'s Start session still starts the full session', same(await started('SBX-73')), same(start));
    await drop('SBX-74', 'implementing');
    inDlg('.btn.research').click();
    check('an Implementing drop\'s Research only still stops after research', same(await started('SBX-74')), same(research));
    check('a started card waits in To Do, dimmed and turning (ld-spin), not to be dragged, its workspace and terminal shown',
      [place('SBX-74')[0], waits('SBX-74'), opened.filter(o => o[0].startsWith('SBX-74'))],
      ['todo', [true, true, false], [['SBX-74', '/ws/SBX-74'], ['SBX-74-1']]]);
    check('each start said so, and no other request went out', [TOASTS.splice(0).map(t => t.split(' · ')[0]), sent.filter(([p]) => p !== 'jira/start').map(([p]) => p)],
      [['Started SBX-75', 'Started SBX-76', 'Started SBX-71', 'Started SBX-72', 'Started SBX-77', 'Started SBX-73', 'Started SBX-74'], []]);

    // the keyboard's drop: the card's menu (ContextMenu) has Move to, its lanes each doing what a drop there does
    sent.length = 0;
    card('SBX-21').focus();
    key('ContextMenu');
    const text = it => { const d = document.createElement('div'); d.innerHTML = it.html; return words(d); };
    const item = (name, items = menus.at(-1) || []) => items.find(it => it !== 'sep' && text(it) === name) || { action() {} };
    check('a To Do card\'s menu has Move to after Start session…', (menus.at(-1) || []).filter(it => it !== 'sep').map(text).slice(0, 3), ['Details…Space', 'Start session…', 'Move to']);
    const sub = () => (item('Move to').items ? item('Move to').items() : []).filter(it => it !== 'sep');
    const lanes = sub();
    check('its Move to, a submenu: To Do ticked, then each lane a drop starts it in, saying which button it gets, the review lanes left out',
      lanes.map(it => [text(it), it.title || '']), [['✓To Do', 'SBX-21 waits in To Do'], ['Research…', 'Research only…'], ['Implementing…', 'Start session…'], ['Verifying…', 'Start session…']]);
    item('Research…', lanes).action();
    await upon(() => dlg() && dlg().matches('.wm'), 8000, 'the dialog dressed (CB.modal)');
    check('Research… opens Start session on it with Research only the button with the keyboard, the card in To Do', [inDlg('.tk').value, primary(), focused(), place('SBX-21')],
      ['SBX-21', [['Cancel', 'cancel', 'Esc'], ['Start session', 'secondary', ''], ['Research only', 'action', '⌘↵']], 'Research only', before]);
    key('Escape');
    check('and Esc gives the keyboard back to the card, nothing sent', [!!dlg(), focused(), sent.length], [false, 'j:SBX-21', 0]);
    key('ContextMenu');
    item('Implementing…', sub()).action();
    await upon(() => dlg() && dlg().matches('.wm'), 8000, 'the dialog dressed (CB.modal)');
    check('Implementing… opens it with Start session the button with the keyboard', [inDlg('.tk').value, primary(), focused()], ['SBX-21', [['Cancel', 'cancel', 'Esc'], ['Research only', 'secondary', ''], ['Start session', 'action', '⌘↵']], 'Start session']);
    inDlg('.btn.cancel').click();

    // a lane that cannot start it refuses the drop and says why
    said = await drop('SBX-21', 'in-review');
    check('a To Do card Jira has in To Do dropped on the review lane: refused, why said, no dialog, nothing sent, the card where it was',
      [said, !!dlg(), sent.length, place('SBX-21'), TOASTS.splice(0)], [['refused', 'Start it first'], false, 0, before, ['SBX-21: Start it first, from its card']]);

    DASHBOARD.todo.issues = DASHBOARD.todo.issues.filter(i => !keys.includes(i.key));
    window.fetch = realFetch;
    window.showMenu = keepMenu;
    CB.ws = keepWs;
    CB.term = keepTerm;
    CB.dash.refresh();
    await upon(() => keys.every(k => !card(k)));
    width(1400); resized(); await settle();
  }

  // ---- r20: swimlanes. One set of columns for every lane (an epic, or no epic), under one header that
  // stays at the top: a column has the same place and width in every lane, folds in all of them at once
  // (by itself when no lane has a card in it, or by hand from its head) and takes a width dragged on its
  // edge in all of them; a cell's cards stack, five and a quiet "+N more"; a collapsed lane keeps a line
  // of its counts under the columns; a card drags between the columns of its own lane only
  async function swimlanes() {
    const keep = JSON.stringify(DASHBOARD), realFetch = window.fetch, sent = [];
    window.fetch = async (url, o = {}) => { if ((o.method || 'GET') !== 'GET') sent.push(String(url)); return realFetch(url, o); };
    const epic = (key, summary, status, category) => ({ key, summary, type: 'Epic', status, category, parent: null });
    const child = (key, summary, parent) => ({ key, summary, type: 'Story', status: 'To Do', category: 'new', mine: true, onBoard: false, parent });
    const bugs = epic('SBX-600', 'Lower-priority UI bugs', 'To Do', 'new'), api = epic('SBX-900', 'Improvements to the API', 'In Progress', 'indeterminate');
    DASHBOARD.todo.issues = [bugs, api, child('SBX-20', 'Bulk export of the audit log', null)];
    DASHBOARD.epics = [{ ...bugs, url: 'https://jira.example.test/browse/SBX-600', total: 4, done: 1, fetched: ago(1), children: [1, 2, 3].map(i => child('SBX-70' + i, 'Bug ' + i, bugs)) },
      { ...api, url: 'https://jira.example.test/browse/SBX-900', total: 47, done: 9, fetched: ago(1), children: Array.from({ length: 40 }, (_, i) => child('SBX-' + (1100 + i), 'API change ' + (i + 1), api)) }];
    for (const t of DASHBOARD.tickets) if (t.key === 'SBX-12' || t.key === 'SBX-16') t.parent = api;
    DASHBOARD.tickets.push(ticket('SBX-1200', 'implementing', 'In Progress', { parent: api }));
    width(1400); resized();
    CB.dash.refresh();
    await until(() => $('.ep-sec[data-sec="SBX-900"]') && $('.ep-sec[data-sec="SBX-600"]') && $('.ep-sec .ep-names > .bd-col'));
    if ($('.ep-sec[data-sec="SBX-600"]').classList.contains('folded')) { $('.ep-sec[data-sec="SBX-600"] .ep-fold').click(); await sleep(60); }
    await settle();
    const box = $('.bd-secs'), heads = () => [...document.querySelectorAll('.ep-sec > .ep-top > .ep-names')], cols = () => [...(heads()[0] || { children: [] }).children];
    const rows = () => [...heads(), ...document.querySelectorAll('.ep-sec:not(.folded) > .ep-cols')];
    const xs = row => [...row.children].map(c => { const r = c.getBoundingClientRect(); return Math.round(r.left * 2) / 2 + '+' + Math.round(r.width * 2) / 2; }).join(' ');
    check('r20: the board draws the mix: no epic and two epics, the one with only Open items open, each lane with its own header of the columns',
      [secsOf(), cols().length, rows().length, !$('.bd-cols')], [['SBX-900', '', 'SBX-600'], 10, 6, true]);

    // the columns line up: x and width alike in the header and every lane, at a laptop's, a 1440px and a wide screen's widths
    const seen = {};
    for (const [w, label] of [[1240, '1280'], [1400, '1440'], [2520, '2560']]) {
      width(w); resized(); await sleep(60);
      const open = cols().filter(c => !c.classList.contains('folded')), share = open.map(c => Math.round(c.getBoundingClientRect().width));
      seen[label] = [new Set(rows().map(xs)).size, rows().every(r => r.children.length === 10), Math.min(...share) >= 162, new Set(share).size, box.scrollWidth > box.clientWidth + 1 === (open.length * 170 + (10 - open.length) * 44 - 8 > box.clientWidth - 32)];
    }
    check('r20: at 1280, 1440 and 2560 every column has one x and one width in every lane\'s header and cells; the open ones share the width, 162px at least, the board scrolling sideways only under that',
      seen, { 1280: [1, true, true, 1, true], 1440: [1, true, true, 1, true], 2560: [1, true, true, 1, true] });
    // six open columns and four strips fit a 1280px screen's board: no sideways scroll; a card's marks wrap inside it, never cut
    width(1240); resized(); await sleep(60);
    const byHand6 = cols().filter(c => !c.classList.contains('folded')).slice(6).map(c => c.dataset.lane);
    const nameOf = id => cols().find(c => c.dataset.lane === id)?.querySelector('.bd-col-name');
    for (const id of byHand6) nameOf(id)?.click();
    await sleep(80);
    const openN = cols().filter(c => !c.classList.contains('folded')).length;
    const cut = [...document.querySelectorAll('#host .ep-col .bcard')].filter(k => { const kr = k.getBoundingClientRect(); return [...k.querySelectorAll('.bc-foot *')].some(m => m.getClientRects().length && m.getBoundingClientRect().right > kr.right + 0.5); }).map(k => k.dataset.id);
    check('r20c: at a 1280px screen\'s width six open columns and four strips fit with no sideways scroll, and no card\'s marks are cut: they wrap under its key',
      [openN, box.scrollWidth <= box.clientWidth + 1, cut], [6, true, []]);
    for (const id of byHand6) nameOf(id)?.click();
    await sleep(80);
    // a cell with no card is bare: no well, no border; a cell with cards has its well; a hairline guide parts the columns
    const cellLook = c => { const cs = getComputedStyle(c); return [cs.backgroundColor, cs.borderTopColor]; };
    const bareCell = [...document.querySelectorAll('.ep-col:not(.folded)')].find(c => !c.querySelector('.bcard')), fullCell = [...document.querySelectorAll('.ep-col:not(.folded)')].find(c => c.querySelector('.bcard'));
    check('r20c: an empty cell has no fill and no border, one with cards its well, and a 1px guide parts every column from the next',
      [cellLook(bareCell), cellLook(fullCell).every(v => v !== 'rgba(0, 0, 0, 0)'), getComputedStyle(fullCell, '::after').width, [...document.querySelectorAll('.ep-cols')].every(r => getComputedStyle(r.lastElementChild, '::after').content === 'none')],
      [['rgba(0, 0, 0, 0)', 'rgba(0, 0, 0, 0)'], true, '1px', true]);
    width(1400); resized(); await sleep(60);

    // a column folds by itself only when no lane has a card in it; Parked starts folded by hand
    // a column's heads, one in each lane's header; its count across the lanes; a click on its name in the last lane's header
    const headsOf = id => [...document.querySelectorAll(`.ep-names > .bd-col[data-lane="${id}"]`)], headOf = id => headsOf(id)[0] || document.createElement('i');
    const nOf = id => headsOf(id).reduce((n, c) => n + +(c.querySelector('.lane-count') || {}).textContent, 0);
    const clickHead = id => headsOf(id).at(-1)?.querySelector('.bd-col-name')?.click();
    const foldedEverywhere = id => headsOf(id).length === 3 && headsOf(id).every(c => c.classList.contains('folded')) && [...document.querySelectorAll(`.ep-col[data-lane="${id}"]`)].every(c => c.classList.contains('folded'));
    const openEverywhere = id => headsOf(id).length === 3 && headsOf(id).every(c => !c.classList.contains('folded')) && [...document.querySelectorAll(`.ep-col[data-lane="${id}"]`)].every(c => !c.classList.contains('folded'));
    const ids = cols().map(c => c.dataset.lane), byHand = ['parked'];
    check('r20: a column folds by itself only when it is empty in every lane, and then in every lane; one with a card in any lane is open in all of them',
      [ids.filter(id => !byHand.includes(id) && (nOf(id) === 0) !== foldedEverywhere(id)), ids.filter(id => !byHand.includes(id) && nOf(id) > 0 && !openEverywhere(id)), ids.some(id => nOf(id) === 0), cols().map(c => c.querySelector('.lane-count').textContent).every(t => /^\d+$/.test(t))],
      [[], [], true, true]);
    const oneLane = ids.find(id => nOf(id) > 0 && [...document.querySelectorAll(`.ep-col[data-lane="${id}"]`)].filter(c => c.querySelector('.bcard')).length === 1);
    check('r20: a column with cards in one lane only is open in every lane, its other cells empty wells with no words',
      [!!oneLane, oneLane && openEverywhere(oneLane), oneLane && [...document.querySelectorAll(`.ep-col[data-lane="${oneLane}"]`)].filter(c => !c.querySelector('.bcard')).map(c => c.innerText.trim()).filter(Boolean)], [true, true, []]);
    // by hand: a click on a column's name folds it in every lane, cards or not, and unfolds an empty one; the store keeps both
    const empty = ids.find(id => id !== 'parked' && nOf(id) === 0);
    clickHead('implementing'); await sleep(60);
    const shut = [foldedEverywhere('implementing'), document.querySelectorAll('.ep-col[data-lane="implementing"] .bcard').length];
    clickHead(empty); await sleep(60);
    check('r20: a click on a column\'s name in any lane\'s header folds it in every lane, its cards hidden, and opens one empty in every lane; the board keeps both folds',
      [shut, openEverywhere(empty), store.get('board.colFolds')], [[true, 0], true, { parked: true, implementing: true, [empty]: false }]);
    const strip = headsOf('implementing')[1] || document.createElement('i'), stripCell = $('.ep-sec[data-sec=""] .ep-col[data-lane="implementing"]') || document.createElement('i');
    const shown = e => [...e.querySelectorAll('.bd-col-name > *')].filter(x => x.getClientRects().length).map(x => x.className + (x.classList.contains('lane-count') ? ' ' + x.textContent : ''));
    check('r20 a2: a folded column is a 36px strip in every lane: its head keeps only its mark and that lane\'s count, the name in the tooltip; the strip names it downward',
      [headsOf('implementing').map(c => Math.round(c.getBoundingClientRect().width)), shown(strip), (strip.querySelector('.bd-col-name') || {}).title?.split('\n')[0].startsWith('Implementing'),
        (stripCell.querySelector('.ep-strip') || {}).textContent, getComputedStyle(stripCell.querySelector('.ep-strip') || stripCell).writingMode, (strip.querySelector('.bd-col-name') || { getAttribute: () => '' }).getAttribute('aria-label')],
      [[36, 36, 36], ['lane-mark', 'lane-count 1'], true, 'Implementing', 'vertical-rl', 'Implementing, 1 card']);
    check('r20c: every lane\'s row of column names is one line, about 32px, folded columns and all: no band under it',
      heads().map(r => Math.round(r.getBoundingClientRect().height)).filter(hgt => hgt > 32), []);
    stripCell.click(); await sleep(60);
    const stripOpened = openEverywhere('implementing');
    clickHead('implementing'); await sleep(60);
    $('.ep-sec[data-sec="SBX-600"] .ep-col[data-lane="implementing"]')?.click(); await sleep(60);
    check('r20 a2: a click on a folded strip, in any lane, unfolds the column in every lane', [stripOpened, openEverywhere('implementing')], [true, true]);
    clickHead(empty); await sleep(60);
    check('r20: clicked again, each is back as it was in every lane, and the board keeps no fold by hand of either', [openEverywhere('implementing'), foldedEverywhere(empty), headOf('implementing').querySelector('.bd-col-name')?.getAttribute('aria-expanded'), store.get('board.colFolds')], [true, true, 'true', { parked: true }]);

    // a cell's cards stack: one per row, each as wide as its column; five, then a quiet "+35 more"
    const cells = [...document.querySelectorAll('.ep-col:not(.folded)')].filter(c => c.querySelector('.bcard'));
    const sideBySide = cells.filter(c => {
      const rs = [...c.querySelectorAll(':scope > .lane-body > .bcard')].map(k => k.getBoundingClientRect()), cr = c.getBoundingClientRect();
      return rs.some((a, i) => rs.some((b, j) => i !== j && a.top < b.bottom - 1 && b.top < a.bottom - 1)) || rs.some(r => Math.abs(r.width - (cr.width - 14)) > 1.5 || Math.abs(r.left - (cr.left + 7)) > 1.5);
    }).map(c => c.dataset.sec + '/' + c.dataset.lane);
    check('r20: no two cards of a cell share a row: they stack, each as wide as its column', [cells.length > 4, sideBySide], [true, []]);
    const big = () => $('.ep-sec[data-sec="SBX-900"] .ep-col[data-lane="todo"]'), more = () => big().querySelector('.lane-more');
    check('r20: a cell of 40 shows 5 cards and a quiet "+35 more"', [big().querySelectorAll('.bcard').length, more() && more().textContent, more() && getComputedStyle(more()).color === getComputedStyle(headOf('todo').querySelector('.lane-count') || more()).color], [5, '+35 more', true]);
    motionOn(true);
    const before = big().getBoundingClientRect().height;
    more()?.click();
    await upon(() => big().querySelectorAll('.bcard').length === 40, 2000);
    const revealed = big().getAnimations().filter(a => 'clipPath' in a.effect.getKeyframes()[0]).map(ms);
    check('r20: "+35 more" opens the cell in place, its 40 cards one under another, from its old box (CB.motion.reveal over --motion-size); Show fewer puts it back',
      [big().querySelectorAll('.bcard').length, big().getBoundingClientRect().height > before * 4, more()?.textContent, revealed], [40, true, 'Show fewer', [170]]);
    await settle();
    more()?.click();
    await upon(() => big().querySelectorAll('.bcard:not(.mo-ghost)').length === 5, 2000);
    const leaving = big().querySelectorAll('.bcard.mo-ghost').length;
    await settle();
    check('r20: Show fewer puts the cell back to its 5 cards at once, the others leaving as ghosts gone once they end', [leaving > 0, big().querySelectorAll('.bcard').length], [true, 5]);
    motionOn(false);

    // a collapsed lane: its header alone, the epic's line and its names with its counts, over the columns
    $('.ep-sec[data-sec="SBX-900"] .ep-fold').click();
    await until(() => $('.ep-sec[data-sec="SBX-900"]').classList.contains('folded'));
    const centre = e => { const r = e.getBoundingClientRect(); return Math.round(r.left + r.width / 2); };
    const counts = [...($('.ep-sec[data-sec="SBX-900"] .ep-names') || document.createElement('i')).children];
    const sec900 = $('.ep-sec[data-sec="SBX-900"]'), top900 = $('.ep-top', sec900);
    check('r20 a2: a collapsed lane is its header alone: the epic\'s line and its names with its counts, each over the centre of its column',
      [counts.map(centre).join() === [...$('.ep-sec[data-sec=""] .ep-cols').children].map(centre).join(), counts.filter(c => +c.querySelector('.lane-count').textContent).map(c => c.dataset.lane + ' ' + c.querySelector('.lane-count').textContent),
        ($('.ep-cols', sec900) || { children: [] }).children.length, Math.round(sec900.getBoundingClientRect().height) === Math.round(top900.getBoundingClientRect().height)],
      [true, ['todo 40', 'implementing 2', 'in-review 1'], 0, true]);
    $('.ep-sec[data-sec="SBX-900"] .ep-fold').click();
    await until(() => !$('.ep-sec[data-sec="SBX-900"]').classList.contains('folded'), 2000);

    // amendment 2: each lane's header is sticky in its section, pinned at the top while its section spans
    // the board's top, pushed up by the section's bottom at the hand-off; the epic's line stays at the
    // left as the board scrolls sideways while the names move with their columns; the shadow only while pinned
    width(1240); resized(); await sleep(60);
    box.scrollLeft = 0; box.scrollTop = 0; await sleep(20); intersected(); await sleep(60);
    const boxTop = () => box.getBoundingClientRect().top, none = document.createElement('i'), topOf = key => $(`.ep-sec[data-sec="${key}"] > .ep-top`) || none, secOf = key => $(`.ep-sec[data-sec="${key}"]`) || none;
    const rel = e => Math.round(e.getBoundingClientRect().top - boxTop()), bottom = e => Math.round(e.getBoundingClientRect().bottom - boxTop());
    const shadowed = key => getComputedStyle(topOf(key)).boxShadow.includes('8px 10px -8px'), pinnedAs = key => [topOf(key).classList.contains('pinned'), shadowed(key)];
    const atTop = [rel(topOf('SBX-900')), pinnedAs('SBX-900'), pinnedAs('')];
    const scrollTo = async y => { box.scrollTop = y; await sleep(20); intersected(); await sleep(20); };
    const s900 = () => box.scrollTop + secOf('SBX-900').getBoundingClientRect().top - boxTop();
    await scrollTo(s900() + 120);
    const deep = [rel(secOf('SBX-900')), rel(topOf('SBX-900')), pinnedAs('SBX-900'), pinnedAs(''), rel(topOf('')) > bottom(topOf('SBX-900'))];
    check('r20 a2: a lane\'s header is pinned at the top (top: 0) while its section spans the board\'s top, its shadow on; at the top of the board no header is pinned or shadowed',
      [atTop, deep], [[0, [false, false], [false, false]], [-120, 0, [true, true], [false, false], true]]);
    const hh = topOf('SBX-900').getBoundingClientRect().height;
    await scrollTo(box.scrollTop + secOf('SBX-900').getBoundingClientRect().bottom - boxTop() - Math.round(hh / 2));
    const handoff = [bottom(topOf('SBX-900')) === bottom(secOf('SBX-900')), rel(topOf('SBX-900')) < 0, bottom(topOf('SBX-900')) <= rel(topOf('')), rel(topOf('')) > 0];
    await scrollTo(box.scrollTop + secOf('SBX-900').getBoundingClientRect().bottom - boxTop() + 30);
    check('r20 a2: at the hand-off the outgoing header\'s bottom is its section\'s bottom, pushed up by it, and the next header is below it, never over it; then the next one pins',
      [handoff, rel(topOf('')), pinnedAs('')], [[true, true, true, true], 0, [true, true]]);
    const lane = secOf(''), at = q => lane.querySelector(q) || none;
    const headX = () => Math.round(at('.ep-head').getBoundingClientRect().left), colX = () => Math.round(at('.ep-names > .bd-col[data-lane="research"]').getBoundingClientRect().left), cellX = () => Math.round(at('.ep-col[data-lane="research"]').getBoundingClientRect().left);
    const x0 = [headX(), colX()];
    box.scrollLeft = 200; await sleep(40);
    check('r20 a2: scrolled sideways, the epic\'s line keeps its x while its column names move with their columns, each over its own cells',
      [box.scrollLeft, headX() - x0[0], colX() - x0[1], colX() === cellX()], [200, 0, -200, true]);
    // 5c: through SBX-900's 40 cards shown whole, the header at the board's top is always the one of the
    // lane under it: SBX-900's until its last row goes, then the next one's; the folded strips' names stay
    // under the pinned header, whole, and go with their lane
    box.scrollLeft = 0; await scrollTo(0);
    more()?.click();
    await until(() => big().querySelectorAll('.bcard').length === 40, 2000);
    await sleep(60);
    const probeX = () => box.getBoundingClientRect().left + 24, keyAt = y => { const e = document.elementFromPoint(probeX(), y), t = e && e.closest('.ep-top'); return t ? t.closest('.ep-sec').dataset.sec : null; };
    const spanning = y => { const s = [...document.querySelectorAll('.ep-sec')].find(x => { const r = x.getBoundingClientRect(); return r.top <= y && r.bottom > y; }); return s ? s.dataset.sec : null; };
    const s900top = s900(), s900end = s900top + secOf('SBX-900').getBoundingClientRect().height, walk = [], wrong = [];
    for (let y = s900top + 50; y < s900end + 150; y += 37) {
      await scrollTo(y);
      const at = boxTop() + 1, k = keyAt(at);
      if (k !== spanning(at)) wrong.push([box.scrollTop, k, spanning(at)]);
      if (k !== null && walk.at(-1) !== k) walk.push(k);
    }
    check('r20c 5c: scrolling through SBX-900\'s 40 cards, the header pinned at the top is SBX-900\'s until its section ends, then the next lane\'s, never another\'s',
      [big().querySelectorAll('.bcard').length, walk, wrong], [40, ['SBX-900', ''], []]);
    await scrollTo(s900top + Math.round((s900end - s900top) / 2));
    const head900 = topOf('SBX-900').getBoundingClientRect(), boxR = box.getBoundingClientRect();
    const labels = [...document.querySelectorAll('.ep-sec[data-sec="SBX-900"] .ep-col.folded > .ep-strip')];
    const placed = labels.map(l => { const r = l.getBoundingClientRect(), cell = l.parentElement.getBoundingClientRect(); return [l.textContent, r.height > 16, r.top >= head900.bottom - 0.5, r.bottom <= cell.bottom + 0.5, r.top >= boxR.top && r.bottom <= boxR.bottom]; });
    check('r20c: halfway through SBX-900, each folded strip\'s name is whole in view, under the pinned header and inside its cell',
      [labels.length >= 2, placed.filter(p => !p.slice(1).every(Boolean))], [true, []]);
    await scrollTo(s900end + 60);
    check('r20c: once SBX-900 has scrolled past, its strips\' names went with it', labels.every(l => l.getBoundingClientRect().bottom <= boxTop() + 0.5), true);
    more()?.click();
    await until(() => big().querySelectorAll('.bcard').length === 5, 2000);
    box.scrollLeft = 0; await scrollTo(0);
    check('r20 a2: scrolled back to the top, no header is pinned or shadowed', ['SBX-900', '', 'SBX-600'].map(pinnedAs), [[false, false], [false, false], [false, false]]);
    width(1400); resized(); await sleep(60);

    // a card drags between the columns of its own lane: the cells of its lane are marked, a cell of another lane takes no drop
    const card = $('.bcard[data-id="t:SBX-1200"]'), dt = new DataTransfer(), own = $('.ep-sec[data-sec="SBX-900"] .ep-col[data-lane="verifying"]'), other = $('.ep-sec[data-sec=""] .ep-col[data-lane="verifying"]');
    card.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
    await sleep(40);
    const marked = [...document.querySelectorAll('.ep-col.drop-ok, .ep-col.drop-refused, .ep-col.drop-no')].map(c => c.dataset.sec);
    const overOn = cell => { const r = cell.getBoundingClientRect(), e = new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: r.left + 20, clientY: r.top + 20 }); cell.dispatchEvent(e); return [cell.classList.contains('drop-over'), e.defaultPrevented]; };
    const onOther = overOn(other);
    const awayHead = other.querySelector(':scope > .lane-head') || other;
    check('r20c: over a cell of another lane the drag says faintly where drops stay, the cursor not-allowed, its drop effect none',
      [other.classList.contains('drop-away'), awayHead.dataset.drop, getComputedStyle(other.closest('.ep-sec').querySelector('.ep-names > .bd-col[data-lane="verifying"] > .bd-col-name'), '::after').content, getComputedStyle(other).cursor, dt.dropEffect],
      [true, "Drops stay in SBX-900's row", '"Drops stay in SBX-900\'s row"', 'not-allowed', 'none']);
    other.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
    const sentOther = sent.length;
    card.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
    await sleep(40);
    const onOwn = overOn(own);
    check('r20: a card dragged marks only the cells of its own lane, dashed where it can land; a cell of another lane takes no drop and the drop there does nothing',
      [new Set(marked).size === 1 && marked[0] === 'SBX-900', !!own.matches('.drop-ok'), onOther, sentOther, onOwn], [true, true, [false, false], 0, [true, true]]);
    own.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
    card.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: dt }));
    await until(() => sent.length > 0 && $('.ep-sec[data-sec="SBX-900"] .ep-col[data-lane="verifying"] .bcard[data-id="t:SBX-1200"]'));
    check('r20: dropped on a cell of its own lane, the card moves there and the move is asked for',
      [sent.length, !!$('.ep-sec[data-sec="SBX-900"] .ep-col[data-lane="verifying"] .bcard[data-id="t:SBX-1200"]')], [1, true]);
    {
      // Z5-09: a card dropped into a cell that already shows five is shown there, the cell opened whole, and scrolled into view
      for (let i = 0; i < 6; i++) DASHBOARD.tickets.push({ ...ticket('SBX-' + (1300 + i), 'awaiting-review', 'In Review', { parent: api }), started: new Date(Date.now() - (i + 1) * 60000).toISOString() });
      CB.dash.refresh();
      const full = () => $('.ep-sec[data-sec="SBX-900"] .ep-col[data-lane="awaiting-review"]');
      await until(() => full() && full().querySelectorAll('.bcard').length === 6, 3000);
      const shownBefore = full() ? full().querySelectorAll('.bcard').length : 0;
      const mover = $('.ep-sec[data-sec="SBX-900"] .bcard[data-id="t:SBX-1200"]'), dt2 = new DataTransfer();
      box.scrollTop = 0; box.scrollLeft = 0;
      mover.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt2 }));
      await sleep(40);
      const fr = full().getBoundingClientRect();
      full().dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt2, clientX: fr.left + 20, clientY: fr.top + 20 }));
      full().dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt2 }));
      mover.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: dt2 }));
      await sleep(80);
      const landed = full() && full().querySelector('.bcard[data-id="t:SBX-1200"]'), lr = landed && landed.getBoundingClientRect(), br = box.getBoundingClientRect();
      check('Z5-09: dropped into a cell of six, last by its order, the card shows in it, the cell whole (not five and +2 more), and in view',
        [shownBefore, !!landed, full() ? full().querySelectorAll('.bcard').length : 0, !!lr && lr.top >= br.top - 0.5 && lr.bottom <= br.bottom + 0.5 && lr.left >= br.left - 0.5 && lr.right <= br.right + 0.5],
        [6, true, 7, true]);
      DASHBOARD.tickets = DASHBOARD.tickets.filter(t => !/^SBX-13\d\d$/.test(t.key));
      { const m = full() && full().querySelector('.lane-more'); if (m && /fewer/i.test(m.textContent)) m.click(); }
      CB.dash.refresh();
      await sleep(80);
    }

    // a column's edge in the header sizes it in every lane, 190 to 400px, and the board keeps the width
    const grip = () => headOf('research').querySelector('.bd-col-grip') || document.createElement('i'), cellW = id => rows().map(r => Math.round((r.querySelector(`[data-lane="${id}"]`) || r).getBoundingClientRect().width));
    const pointer = (type, el, x) => el.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, button: 0, buttons: type === 'pointerup' ? 0 : 1, clientX: x, clientY: 10, pointerId: 1, isPrimary: true, pointerType: 'mouse' }));
    {
      // Z8-13: at text 16 (--k 16/13) a narrow board's open columns keep 162px scaled (199px), its strips 36px scaled (44px), and the board's least width grows with them
      const root = document.documentElement, was = root.style.getPropertyValue('--k');
      width(900); resized(); await sleep(60);
      const widths = () => { const row = $('.ep-sec .ep-cols'); return row ? [...row.children].map(c => [c.classList.contains('folded'), Math.round(c.getBoundingClientRect().width)]) : []; };
      const at13 = widths(), min13 = getComputedStyle(box.querySelector('.ep-sec')).width;
      root.style.setProperty('--k', String(16 / 13));
      await sleep(60);
      const at16 = widths();
      const pill = document.createElement('span');
      pill.className = 'bc-status'; pill.textContent = 'merged'; ($('#host .bcard .bc-id') || document.body).append(pill);
      const pillH = Math.round(pill.getBoundingClientRect().height);
      pill.remove();
      check('Z8-13: at text 13 an open column is 162px at least and a strip 36px; at text 16, 199px and 44px, the board wider, a status pill 21px tall',
        [at13.filter(([f]) => !f).every(([, w]) => w >= 162) && at13.some(([f, w]) => !f && w === 162), at13.filter(([f]) => f).every(([, w]) => w === 36),
          at16.filter(([f]) => !f).every(([, w]) => w >= 199) && at16.some(([f, w]) => !f && w === 199), at16.filter(([f]) => f).every(([, w]) => w === 44), parseFloat(getComputedStyle(box.querySelector('.ep-sec')).width) > parseFloat(min13), pillH],
        [true, true, true, true, true, 21]);
      if (was) root.style.setProperty('--k', was); else root.style.removeProperty('--k');
      width(1400); resized(); await sleep(60);
    }
    {
      // Z5-14: a board wider than its view fades its edge toward more lanes; titles wrap to two lines, then ellipsize
      width(900); resized(); await sleep(60);
      box.scrollLeft = 0; box.dispatchEvent(new Event('scroll')); await sleep(30);
      const edges = () => [box.classList.contains('edge-l'), box.classList.contains('edge-r'), getComputedStyle(box).maskImage !== 'none'];
      const atStart = edges(), scrolls = box.scrollWidth > box.clientWidth + 1;
      box.scrollLeft = box.scrollWidth; box.dispatchEvent(new Event('scroll')); await sleep(30);
      const atEnd = edges();
      box.scrollLeft = 0;
      width(2560); resized(); await sleep(60);
      const wide = edges();
      const title = $('#host .bcard .bc-title');
      check('Z5-14: scrollable sideways the board fades its right edge at the start, its left at the end, none when it fits; a card title clamps at two lines with its whole text in its tooltip',
        [scrolls, atStart, atEnd, wide, title && getComputedStyle(title).webkitLineClamp, title && title.title === title.textContent],
        [true, [false, true, true], [true, false, true], [false, false, false], '2', true]);
      // W117b K5: a title too long for its two lines is cut on the second where a word ends ("…in th…" no more)
      check('W117b K5: a card title too long for its two lines is cut where a word ends, its words kept',
        [await WORDCUT.fill($('#dash'), title, 'Remind customers of overdue invoices by email before the statement closes for the month'), title.title === title.textContent], [{ wclip: true, mid: [], cut: true }, true]);
      {
        // W117d: a card landing on its lane (.moving's bc-land, from scale .97: played here, as reduced
        // motion has it none) whose title is fitted as it lands, under that scale; landed, the title ends
        // where a word ends, as a twin card's never scaled does
        const card = title.closest('.bcard'), twin = card.cloneNode(true), twinTitle = twin.querySelector('.bc-title'), was = [...title.childNodes];
        twinTitle.removeAttribute('style');
        delete twinTitle.dataset.wclip;
        card.after(twin);
        card.style.animation = 'bc-land 600ms linear';
        title.textContent = twinTitle.textContent = 'Customers in the invoice header and the statement footer, not accounts and invoices';
        const scaledAt = title.getBoundingClientRect().width / parseFloat(getComputedStyle(title).width);
        await until(() => wordclip.settled($('#dash')));
        for (const a of card.getAnimations()) a.finish();
        card.style.animation = '';
        await sleep(30);
        check('W117d: a card title fitted as the card lands (scale .97) ends, once landed, where a word ends, as a card never scaled does',
          [scaledAt < 0.99, WORDCUT.mid(title), !!WORDCUT.shown(title) && WORDCUT.shown(title) === WORDCUT.shown(twinTitle)], [true, [], true]);
        twin.remove();
        title.replaceChildren(...was);
      }
      {
        // W117d: rows in a dialog fitted as it enters (CB.modal's open, CB.motion.enter: it fades in and
        // settles 6px, no scale today), held mid-entrance, end where a word ends once it has entered, as
        // twins fitted after it has
        CB.motion.reduced(false);
        const LONG = 'Customers in the invoice header and the statement footer, not accounts and invoices';
        const ONE = 'white-space: nowrap; overflow: hidden; text-overflow: ellipsis; width: 150px';
        const TWO = 'display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; width: 180px';
        const m = document.createElement('div');
        m.className = 'modal';
        m.innerHTML = `<div class="form"><h2>Move ticket</h2><div class="dlg-rows"></div><div class="row-btns"><button type="button" class="btn cancel">Cancel</button></div></div>`;
        document.body.appendChild(m);
        CB.modal.adopt(m, { size: 's' });
        wordclip.watch(m);
        const entering = m.getAnimations().filter(a => a.playState === 'running');
        entering.forEach(a => a.pause());
        const rows = $('.dlg-rows', m);
        rows.innerHTML = `<div class="wclip" style="${ONE}">${LONG}</div><div class="wclip" style="${TWO}">${LONG} ${LONG}</div>`;
        await until(() => wordclip.settled(m));
        const during = [entering.length > 0, entering.every(a => a.playState === 'paused'), getComputedStyle(m).translate !== 'none' && getComputedStyle(m).translate !== '0px'];
        entering.forEach(a => a.finish());
        await sleep(30);
        rows.insertAdjacentHTML('beforeend', `<div class="wclip" style="${ONE}">${LONG}</div><div class="wclip" style="${TWO}">${LONG} ${LONG}</div>`);
        await until(() => wordclip.settled(m));
        const [one, two, oneTwin, twoTwin] = rows.children;
        check('W117d: rows fitted in a dialog as it enters end, once it has entered, where a word ends, as rows fitted after it has',
          [during, WORDCUT.mid(rows), [one, two].map(el => el.dataset.wclip), [WORDCUT.shown(one) === WORDCUT.shown(oneTwin), WORDCUT.shown(two) === WORDCUT.shown(twoTwin)]],
          [[true, true, true], [], ['cut', 'clamp'], [true, true]]);
        Element.prototype.remove.call(m);
        CB.motion.reduced(null);
      }
      width(1400); resized(); await sleep(60);
    }
    {
      // Z5-11: arrows move the keyboard between cards: ↑ ↓ in a column through its cells, ← → to the next column's nearest card
      const key = (el, k) => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
      const inCol = lane => [...document.querySelectorAll(`#host .ep-col[data-lane="${lane}"]:not(.folded) .bcard`)].filter(k => k.getClientRects().length);
      const lanesWith = [...new Set([...document.querySelectorAll('#host .ep-col')].map(c => c.dataset.lane))].filter(l => inCol(l).length);
      const lane = lanesWith.find(l => inCol(l).length >= 2) || lanesWith[0], col = inCol(lane), start = col[0];
      start.focus();
      key(start, 'ArrowDown');
      const down = document.activeElement;
      key(down, 'ArrowUp');
      const up = document.activeElement;
      key(up, 'ArrowUp');
      const top = document.activeElement;
      const next = lanesWith[lanesWith.indexOf(lane) + 1], mid = k => { const r = k.getBoundingClientRect(); return r.top + r.height / 2; };
      const want = next && inCol(next).reduce((b, k) => (Math.abs(mid(k) - mid(start)) < Math.abs(mid(b) - mid(start)) ? k : b));
      key(start, 'ArrowRight');
      const right = document.activeElement;
      key(right, 'ArrowLeft');
      const back = document.activeElement;
      const lastLane = lanesWith.at(-1), last = inCol(lastLane).at(-1);
      last.focus(); key(last, 'ArrowRight'); key(last, 'ArrowDown');
      check('Z5-11: ↓ goes to the next card of the column, ↑ back, ↑ at the top stays; → to the next column\'s nearest card, ← back to a card of the first; at the edges they stay',
        [col.length >= 2, down === col[1], up === start, top === start, !!want && right === want, inCol(lane).includes(back), document.activeElement === last],
        [true, true, true, true, true, true, true]);
    }
    {
      // Z5-13: the grip shows the keyboard's focus ring, not outline none
      grip().focus({ focusVisible: true });
      const cs = getComputedStyle(grip()), focused = document.activeElement === grip() && grip().matches(':focus-visible');
      check('Z5-13: the lane grip, focused by the keyboard, draws a focus ring', [focused, focused ? cs.outlineStyle : 'unfocused', focused ? parseFloat(cs.outlineWidth) >= 1 : false], [true, 'solid', true]);
      grip().blur();
    }
    const w0 = Math.round(headOf('research').getBoundingClientRect().width), gx = grip().getBoundingClientRect().left + 4;
    pointer('pointerdown', grip(), gx); const g = grip();
    pointer('pointermove', g, gx + 60);
    const during = [cellW('research'), store.get('board.colWidths', {}).research];
    pointer('pointermove', g, gx + 900);
    const most = cellW('research')[0];
    pointer('pointermove', g, gx - 900);
    const least = cellW('research')[0];
    pointer('pointermove', g, gx + 60);
    pointer('pointerup', g, gx + 60);
    await sleep(60);
    check('r20: dragging a column\'s edge sizes it in the header and every lane as it goes, 190px to 400px, and the board keeps the width once it is let go',
      [during[0].every(v => v === w0 + 60), during[1], most, least, cellW('research').every(v => v === w0 + 60), (store.get('board.colWidths') || {}).research], [true, undefined, 400, 190, true, w0 + 60]);
    const shares = cols().filter(c => !c.classList.contains('folded') && c.dataset.lane !== 'research').map(c => Math.round(c.getBoundingClientRect().width));
    check('r20: the other open columns still share what is left alike', new Set(shares).size, 1);
    // the edges are one stop for the keyboard: the first lane's; every lane's drags
    const gripsBy = key => [...document.querySelectorAll(`.ep-sec[data-sec="${key}"] .bd-col-grip`)];
    const lastGrip = gripsBy('SBX-600').find(g => g.dataset.lane === 'research') || document.createElement('i'), lx = lastGrip.getBoundingClientRect().left + 4, wNow = Math.round(headOf('research').getBoundingClientRect().width);
    pointer('pointerdown', lastGrip, lx); pointer('pointermove', lastGrip, lx - 30); pointer('pointerup', lastGrip, lx - 30);
    await sleep(60);
    check('r21: the column edges are one tab stop, the first lane\'s header\'s; the others are skipped by Tab yet any lane\'s edge drags the column everywhere',
      [secsOf()[0], gripsBy('SBX-900').filter(g => g.tabIndex === 0).length, ['', 'SBX-600'].map(k => gripsBy(k).length > 0 && gripsBy(k).every(g => g.tabIndex === -1)), cellW('research').every(v => v === wNow - 30)],
      ['SBX-900', 1, [true, true], true]);
    {
      // walkthrough #9: the edges are one roving stop: ↓ moves it to the next column's edge, ↑ back; ← → still size
      const stop = () => gripsBy('SBX-900').filter(g => g.tabIndex === 0).map(g => g.dataset.lane);
      const first = gripsBy('SBX-900').find(g => g.tabIndex === 0), lanesOf = gripsBy('SBX-900').map(g => g.dataset.lane);
      first.focus();
      first.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
      const moved = [stop(), document.activeElement && document.activeElement.dataset.lane];
      document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }));
      check('walkthrough #9: the column edges are one stop that ↓ and ↑ move along the edges, the keyboard going with it',
        [moved, stop(), document.activeElement === gripsBy('SBX-900').find(g => g.tabIndex === 0)], [[[lanesOf[1]], lanesOf[1]], [lanesOf[0]], true]);
      document.activeElement.blur();
    }
    const backGrip = gripsBy('SBX-600').find(g => g.dataset.lane === 'research') || lastGrip, bx = backGrip.getBoundingClientRect().left + 4;
    pointer('pointerdown', backGrip, bx); pointer('pointermove', backGrip, bx + 30); pointer('pointerup', backGrip, bx + 30);
    await sleep(60);
    // every row eases together: a key on the edge, a fold by its name, over --motion-size, no row on its own
    motionOn(true);
    grip().focus();
    grip().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
    const eased = () => rows().map(r => r.getAnimations().filter(a => 'gridTemplateColumns' in a.effect.getKeyframes()[0]).map(a => [ms(a), Math.round(a.startTime || 0)]));
    const byKey = eased();
    check('r20: ← → on the edge size it by 20px, every row easing its columns together over --motion-size, the edge keeping the keyboard',
      [(store.get('board.colWidths') || {}).research, byKey.every(x => x.length === 1 && x[0][0] === 170), new Set(byKey.map(x => x[0] && x[0][1])).size, document.activeElement === grip()], [w0 + 80, true, 1, true]);
    await settle();
    clickHead('implementing');
    await upon(() => headOf('implementing').classList.contains('folded'), 2000);
    const byFold = eased();
    check('r20: a fold by a column\'s name eases every row\'s columns together over --motion-size', [byFold.length, byFold.every(x => x.length === 1 && x[0][0] === 170), new Set(byFold.map(x => x[0] && x[0][1])).size], [rows().length, true, 1]);
    await settle();
    clickHead('implementing'); await sleep(60); await settle();
    grip().dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
    await sleep(60); await settle();
    motionOn(false);
    check('r20: a double-click on the edge gives the column back its share of the board', ['research' in (store.get('board.colWidths') || {}), new Set(cols().filter(c => !c.classList.contains('folded')).map(c => Math.round(c.getBoundingClientRect().width))).size], [false, 1]);
    check('r20: folds and unfolds clicked back to the board\'s own leave no fold by hand but Parked\'s', store.get('board.colFolds'), { parked: true });
    TOASTS.splice(0);
    window.fetch = realFetch;
    Object.assign(DASHBOARD, JSON.parse(keep));
    width(1400); resized();
    CB.dash.refresh();
    await sleep(120);
  }
  const secsOf = () => [...document.querySelectorAll('.ep-sec')].map(e => e.dataset.sec);

  // ---- r21: dock cards (board 5, option D). The top is the title, then the type, key and age; the
  // dock at the foot holds what is attached, PRs then the round, and at its right end the one state,
  // a chip by priority or quiet words. No left edge, no epic pill in an epic's lane, no check blocked
  // word, no Review hand-off button; the hover card says it all; a card is as tall as its title.
  const REVIEW_TIP_WANT = 'Opens the hand-off beside the change, its first file open for review: comment on it, then send it back or approve';
  async function dockCards() {
    const keep = JSON.stringify(DASHBOARD), hoverKept = CB.hoverCards;
    let built = null;
    CB.hoverCards = { attach(box, sel, o) { built = o; }, cancel() {}, closeAll() {} };
    const SAME = 'One title for every card here';
    const epic = { key: 'SBX-800', summary: 'The dock epic', type: 'Epic', status: 'In Progress', category: 'indeterminate' };
    const pr = (n, state, ci) => ({ name: 'repo' + n, branch: 'me/x', pr: { url: `https://github.example.test/o/repo${n}/pull/${n}`, number: n, state, ci } });
    const mk = (key, status, extra) => ({ ...ticket(key, status, 'In Progress', extra), title: SAME });
    DASHBOARD.todo.issues.push(epic);
    DASHBOARD.epics = [{ ...epic, url: 'https://jira.example.test/browse/SBX-800', total: 3, done: 0, fetched: ago(1), children: [] }];
    DASHBOARD.tickets = [
      mk('SBX-81', 'implementing', { parent: epic, sessions: [session('s81', 'working', 'responding')], repos: [pr(1, 'OPEN', 'red'), pr(2, 'OPEN', 'green')], review: { round: 7, open: 32 } }),
      mk('SBX-82', 'implementing', {}),
      mk('SBX-83', 'implementing', { sessions: [session('s83', 'idle', 'your turn')], flags: ['hook-blocked'], hook: { blockedSummary: 'lint found 2 problems' }, autoClean: { blocked: 'web: uncommitted changes', at: ago(5) } }),
      mk('SBX-84', 'implementing', { flags: ['hook-blocked'], hook: { blockedSummary: 'lint found 2 problems' } }),
      mk('SBX-85', 'implementing', { autoClean: { blocked: 'web: uncommitted changes', at: ago(5) } }),
      mk('SBX-86', 'merged', { sessions: [session('s86', 'exited')], repos: [pr(3, 'MERGED', 'green')], review: { verdict: 'approved', round: 3 } }),
      mk('SBX-87', 'awaiting-review', { review: { verdict: 'approved', round: 4 }, space: { exists: true, path: '/tmp/ws/SBX-87' } }),
      mk('SBX-88', 'implementing', { parent: { key: 'SBX-801', summary: 'The parent story', type: 'Story' } }),
      mk('SBX-89', 'implementing', { sessions: [{ ...session('s89', 'exited'), tmux: { session: 'wb-89' } }] }),
      mk('SBX-90', 'awaiting-review', { sessions: [session('s90', 'idle', 'your turn')], repos: [pr(4, 'OPEN', '')], review: { round: 12, open: 3 }, space: { exists: true, path: '/tmp/ws/SBX-90' } }),
      mk('SBX-92', 'merged', { sessions: [session('s92', 'idle', 'your turn')], repos: [pr(7, 'MERGED', 'green')] }),
      mk('SBX-91', 'verifying', { sessions: [session('s91', 'idle', 'your turn')], repos: [pr(5, 'OPEN', 'red'), pr(6, 'OPEN', 'green')], review: { round: 13, open: 32 } }),
    ];
    width(1400); resized();
    CB.dash.refresh();
    const keys = ['SBX-81', 'SBX-82', 'SBX-83', 'SBX-84', 'SBX-85', 'SBX-86', 'SBX-87', 'SBX-88', 'SBX-89', 'SBX-90', 'SBX-91', 'SBX-92'];
    await until(() => keys.every(k => $(`#host .bcard[data-id="t:${k}"]`)));
    await sleep(60);
    const cardOf = k => $(`#host .bcard[data-id="t:${k}"]`);
    const words = e => (e ? e.innerText.replace(/\s+/g, ' ').trim() : '');
    const full = e => (e.classList.contains('dk-round') ? $('.dk-rl', e).textContent : words(e));
    const att = k => [...cardOf(k).querySelectorAll('.dk-att > *')].map(e => e.classList[0] + ':' + full(e));
    const state = k => { const m = $('.dk-st', cardOf(k)); return m ? [m.classList.contains('dk-chip') ? 'chip' : 'quiet', $('.dk-w', m).textContent, m.dataset.tone] : null; };
    const rgb = c => (c.match(/\d+(\.\d+)?/g) || []).slice(0, 3).map(Number), lum = c => rgb(c).reduce((a, b) => a + b, 0);

    check('r21 dock: the top is the title, then the type icon, the key and the age, and no stage word where the lane says the stage',
      [...keys.slice(0, 3).map(k => [words($('.bc-title', cardOf(k))), [...$('.bc-id', cardOf(k)).children].map(e => e.className.split(' ')[0])])],
      [[SAME, ['bc-type', 'bc-key', 'dash-time']], [SAME, ['bc-type', 'bc-key', 'dash-time']], [SAME, ['bc-type', 'bc-key', 'dash-time']]]);
    const dock = $('.bc-dock', cardOf('SBX-81')) || document.createElement('i'), dcs = getComputedStyle(dock), card = cardOf('SBX-81');
    check('r21 dock: every ticket card has a dock 30-34px high at its foot, under a 1px hairline, a shade darker than the card',
      [keys.every(k => $('.bc-dock', cardOf(k))), Math.round(dock.getBoundingClientRect().height) >= 30 && Math.round(dock.getBoundingClientRect().height) <= 34, dcs.borderTopWidth, dcs.borderTopStyle,
        lum(dcs.backgroundColor) < lum(getComputedStyle(card).backgroundColor), Math.abs(dock.getBoundingClientRect().bottom - card.getBoundingClientRect().bottom) <= 1.5],
      [true, true, '1px', 'solid', true, true]);
    check('r21 dock: on the left what is attached, always PRs first (their count and their checks\' dot), then the round: Round 7 · 32 open, Approved, Merged',
      [att('SBX-81'), ($('.dk-att .bf-pr .ci-dot', cardOf('SBX-81')) || { dataset: {} }).dataset.ci, att('SBX-86'), att('SBX-87'), att('SBX-82')],
      [['bf-pr:2', 'dk-round:Round 7 · 32 open'], 'red', ['bf-pr:1', 'dk-round:Merged'], ['dk-round:Approved'], []]);
    check('r21 dock: on the right the one state, by priority: Your turn over a blocked check and clean-up; a check or a clean-up blocked alone; working in blue and ended in grey when nothing needs you; nothing with no session',
      ['SBX-81', 'SBX-82', 'SBX-83', 'SBX-84', 'SBX-85', 'SBX-89'].map(state), [['quiet', 'working', 'work'], null, ['chip', 'Your turn', 'you'], ['chip', 'Check blocked', 'block'], ['chip', 'Clean-up blocked', 'block'], ['quiet', 'ended', 'dim']]);
    const probe = document.createElement('i');
    document.body.append(probe);
    const colourOf = v => { probe.style.color = `var(${v})`; return getComputedStyle(probe).color; };
    check('r21 dock, as Z8-21 has it: the quiet words: working neutral beside a --work dot, ended in grey with no dot',
      [getComputedStyle($('.dk-st', cardOf('SBX-81')) || probe).color === colourOf('--text-dim'), getComputedStyle($('.dk-st', cardOf('SBX-81')) || probe, '::before').backgroundColor === (() => { probe.style.backgroundColor = 'var(--work)'; return getComputedStyle(probe).backgroundColor; })(),
        getComputedStyle($('.dk-st', cardOf('SBX-89')) || probe).color === colourOf('--text-dimmer'), getComputedStyle($('.dk-st', cardOf('SBX-89')) || probe, '::before').display], [true, true, true, 'none']);
    {
      // Z8-21: a state chip is a dot in its meaning's colour and neutral words, only "you" in --you-text; the pill itself is neutral
      const paint = (prop, v) => { const p = document.createElement('i'); p.style[prop] = `var(${v})`; document.body.append(p); const c = getComputedStyle(p)[prop]; p.remove(); return c; };
      const chipOf = tone => document.querySelector(`#host .dk-chip[data-tone="${tone}"]`);
      check('Z8-21: the chips are a coloured dot and neutral words: you --you-text, stop and block --text; no tinted pill',
        ['you', 'block'].map(tone => { const c = chipOf(tone); if (!c) return [tone, 'none']; const bg = getComputedStyle(c).backgroundColor;
          return [tone, getComputedStyle(c, '::before').backgroundColor === paint('backgroundColor', { you: '--you', stop: '--fail', block: '--wait' }[tone]),
            getComputedStyle(c).color === paint('color', tone === 'you' ? '--you-text' : '--text'), bg === paint('backgroundColor', 'none') || !/\b(255, 152, 0|you)\b/.test(bg) && bg !== paint('backgroundColor', { you: '--you', stop: '--fail', block: '--wait' }[tone]),
            !!c.querySelector('svg') && getComputedStyle(c.querySelector('svg')).display]; }),
        [['you', true, true, true, 'none'], ['block', true, true, true, 'none']]); // stop's dot: the r21 stopped case
    }
    probe.remove();
    check('r21 dock: gone are the left edge, the epic\'s pill in its own lane (a story\'s pill stays), the check blocked word, the clean-up broom and the Review hand-off button',
      [keys.map(k => getComputedStyle(cardOf(k)).boxShadow).filter(v => v !== 'none'), !!$('.bc-pill', cardOf('SBX-81')), words($('.bc-pill', cardOf('SBX-88'))).includes('The parent story'),
        keys.filter(k => /check blocked/.test(cardOf(k).querySelector('.bc-foot, .dk-att') ? words($('.dk-att', cardOf(k))) + words($('.bc-foot', cardOf(k))) : '')),
        document.querySelectorAll('#host .bcard .bf-flag[data-note], #host .bcard .bf-rev').length, cardOf('SBX-81').closest('.ep-sec').dataset.sec],
      [[], false, true, [], 0, 'SBX-800']);
    const heights = keys.filter(k => k !== 'SBX-88').map(k => Math.round(cardOf(k).getBoundingClientRect().height));
    check('r21 dock: cards of one title are one height whatever their state, PRs, round or chip', [new Set(heights).size, heights.length], [1, 11]);
    // the words a dock shows by its width: all of them on a wide screen; on a laptop's narrow column the
    // round as its number and a blocked chip as Blocked, every state and round whole, nothing past the dock
    const seen = k => [...cardOf(k).querySelectorAll('.dk-round, .dk-st')].map(words);
    const docksFit = () => keys.filter(k => { const d = $('.bc-dock', cardOf(k)); if (!d) return true; const r = d.getBoundingClientRect(); const att = $('.dk-att', d).getBoundingClientRect(), round = $('.dk-round', d);
      return d.scrollWidth > d.clientWidth + 1 || [...d.querySelectorAll('.dk-st, .dk-att > *')].some(e => e.getBoundingClientRect().right > r.right + 0.5) || (!!round && round.getBoundingClientRect().right > att.right + 0.5); });
    width(2560); resized(); await sleep(120);
    check('r21 dock: on a wide screen the dock says it all: the round in full, and which thing is blocked',
      [seen('SBX-81'), seen('SBX-84'), seen('SBX-85'), seen('SBX-86'), seen('SBX-90'), docksFit()], [['Round 7 · 32 open', 'working'], ['Check blocked'], ['Clean-up blocked'], ['Merged'], ['Round 12 · 3 open', 'Review'], []]);
    width(760); resized(); await sleep(120);
    // a number drawn narrower than its digits is cut, whatever its text says
    const numbersCut = () => keys.filter(k => [...cardOf(k).querySelectorAll('.dk-round > span')].some(e => e.getClientRects().length && e.getBoundingClientRect().width < e.scrollWidth - 0.5));
    const narrow = Math.round(($('.bc-dock', cardOf('SBX-81')) || cardOf('SBX-81')).getBoundingClientRect().width);
    check('r22 dock: in a narrow column the round keeps its number, its open count dropped and its words in its tooltip; a blocked chip says Blocked; two PRs, round 13 and Your turn fit whole in a 146px dock',
      [narrow <= 146, seen('SBX-81'), seen('SBX-91'), seen('SBX-90'), seen('SBX-84'), seen('SBX-83'), ($('.dk-round', cardOf('SBX-81')) || {}).title, docksFit(), numbersCut()],
      [true, ['7', 'working'], ['13', 'Your turn'], ['12', 'Review'], ['Blocked'], ['Your turn'], 'Round 7 · 32 comments: 32 open comments', [], []]);
    width(1400); resized(); await sleep(120);
    const hover = built && built.build(cardOf('SBX-85')), hover81 = built && built.build(cardOf('SBX-81'));
    check('r21 dock: the hover card says in words what the dock sums up: the review round, the PRs and their checks, the clean-up blocked',
      [!!built, hover81 && /Review\s*Round 7 · 32 comments/.test(hover81.innerText), hover81 && /checks failing/.test(hover81.innerText), hover && /auto-clean|clean/i.test(hover.innerText) && /uncommitted changes/.test(hover.innerText)],
      [true, true, true, true]);
    check('N-15: a merged card whose agent waits at your turn needs you not: no Your turn, its dock says ended in quiet words',
      [state('SBX-92'), [...document.querySelectorAll('#host .dk-chip')].filter(m => m.closest('.bcard').dataset.id === 't:SBX-92').length], [['quiet', 'ended', 'dim'], 0]);
    // r22: a hand-off waiting on you is the dock's Review chip, over Your turn; a click is Review hand-off
    const youColour = card => { const m = $('.dk-st', card), p = document.createElement('i'); p.style.color = 'var(--you-text)'; document.body.append(p); const want = getComputedStyle(p).color; p.remove(); return !!m && getComputedStyle(m).color === want; };
    check('r22 dock: a ticket awaiting your review, in its workspace, says Review in the you-orange, over its agent\'s Your turn',
      [state('SBX-87'), state('SBX-90'), ($('.dk-st', cardOf('SBX-90')) || {}).title, youColour(cardOf('SBX-90'))], [['chip', 'Review', 'you'], ['chip', 'Review', 'you'], '3 open comments\n' + REVIEW_TIP_WANT, true]);
    const directKept = CB.direct, handed = [];
    CB.direct = { ...(directKept || {}), reviewHandoff: path => handed.push(path) };
    const reviewChip = $('.dk-st[data-act="review"]', cardOf('SBX-90'));
    if (reviewChip) reviewChip.click();
    await sleep(60);
    if (directKept) CB.direct = directKept; else delete CB.direct;
    check('r22 dock: the Review chip does what the card\'s Review hand-off button did: CB.direct.reviewHandoff with its workspace',
      [handed, !!document.querySelector('.modal, .menu:not(.hidden)')], [['/tmp/ws/SBX-90'], false]);
    const hollow = $('.dk-att .bf-pr .ci-dot', cardOf('SBX-90')), hcs = hollow && getComputedStyle(hollow);
    check('r22 dock: a PR whose checks have no result yet still has its CI mark, a hollow grey dot',
      [hollow && hollow.dataset.ci, hcs && hcs.backgroundColor, hcs && hcs.boxShadow !== 'none'], ['none', 'rgba(0, 0, 0, 0)', true]);
    // polish1 C4: one mark of a meaning on a card: a merged PR's icon and count are as neutral as an
    // open one's, its green the CI dot's alone
    const paint = v => { const p = document.createElement('i'); p.style.color = v; document.body.append(p); const c = getComputedStyle(p).color; p.remove(); return c; };
    const merged = $('.dk-att .bf-pr', cardOf('SBX-86')), mergedIcon = merged && $('svg', merged), mergedDot = merged && $('.ci-dot', merged);
    check('polish1 C4: a merged PR on a card: its icon and count in the neutral of an open one, only its CI dot green',
      [merged && merged.dataset.state, merged && getComputedStyle(merged).color === paint('var(--text-dim)'), mergedIcon && getComputedStyle(mergedIcon).stroke === paint('var(--text-dim)'), mergedDot && getComputedStyle(mergedDot).backgroundColor === paint('var(--done)')],
      ['merged', true, true, true]);
    // polish1 C3: Your turn is one look app-wide: the drawer's session row too, a filled dot, no ring
    CB.dash.details('SBX-83');
    await until(() => !!$('.dd:not(.hidden) .bs-row'), 4000, 'SBX-83\'s drawer with its session row');
    const turnRow = $('.dd:not(.hidden) .bs-row'), turnDot = turnRow && $('.cb-dot', turnRow), turnWord = turnRow && $('.bs-state', turnRow);
    check('polish1 C3: a drawer\'s session row at its turn: the dot filled orange, no ring, and the words Your turn',
      [turnDot && turnDot.dataset.state, turnDot && getComputedStyle(turnDot).backgroundColor === paint('var(--you)'), turnDot && getComputedStyle(turnDot).boxShadow, turnWord && turnWord.textContent], ['turn', true, 'none', 'Your turn']);
    if ($('.dd:not(.hidden) .dd-close')) { $('.dd:not(.hidden) .dd-close').click(); await until(() => !$('.dd:not(.hidden)'), 2000, false); }
    CB.hoverCards = hoverKept;
    Object.assign(DASHBOARD, JSON.parse(keep));
    width(1400); resized();
    CB.dash.refresh();
    await sleep(120);
  }

  // ---- H84: a drag says, lane by lane, what a drop does or why the lane refuses it, before any drop;
  // dragstart alone (no dragover, no drop) marks the lanes and dragend clears them, sending nothing
  async function dragTargets() {
    const keep = JSON.stringify(DASHBOARD), realFetch = window.fetch, realApi = window.api, sent = [];
    window.fetch = async (url, o = {}) => { if ((o.method || 'GET') !== 'GET') sent.push(String(url)); return realFetch(url, o); };
    window.api = async (path, o = {}) => { if (o.method && o.method !== 'GET') sent.push(path); return realApi(path, o); };
    DASHBOARD.todo.issues.push({ key: 'SBX-27', summary: 'Drag me to see why', type: 'Story', status: 'To Do', category: 'new', mine: true });
    Object.assign(DASHBOARD.tickets.find(t => t.key === 'SBX-16'), { repos: [{ name: 'api', branch: 'me/SBX-16', pr: { url: 'https://github.example.test/o/api/pull/16', number: 16, state: 'OPEN' } }] });
    DASHBOARD.sessionBoard = {};
    DASHBOARD.sessions.push({ id: 'adhoc-1', agent: 'claude', state: 'idle', detail: 'your turn', since: ago(5), lastActive: ago(5), cwd: '/Users/me/scratch' });
    width(2560); resized();
    CB.dash.refresh();
    const ids = ['j:SBX-27', 't:SBX-12', 't:SBX-16', 's:adhoc-1'];
    const found = await until(() => ids.every(id => $(`#host .bcard[data-id="${id}"]`)));
    check('the drag cases\' four cards are on the Board', ids.filter(id => !$(`#host .bcard[data-id="${id}"]`)), []);
    if (!found) return;
    // polish1 C3: a session card at its turn says it as a ticket card's dock does: a filled dot, Your turn
    const you = (() => { const p = document.createElement('i'); p.style.color = 'var(--you)'; document.body.append(p); const c = getComputedStyle(p).color; p.remove(); return c; })();
    const adhoc = $('#host .bcard[data-id="s:adhoc-1"]'), adhocDot = $('.bc-state .cb-dot', adhoc), adhocWord = $('.bc-state .bs-state', adhoc);
    check('polish1 C3: a session card at its turn: the dot filled orange, no ring, and the words Your turn',
      [adhocDot.dataset.state, getComputedStyle(adhocDot).backgroundColor === you, getComputedStyle(adhocDot).boxShadow, adhocWord.textContent], ['turn', true, 'none', 'Your turn']);
    { // W119e: a session card's meta keeps its folder's end: its program whole, then the path giving up its
      // middle ("claude · ~/…/spaces/nt-make-the-csv-export-page", not "claude · ~/.local/…"), whole in its title
      const meta = $('.bc-meta', adhoc), path = $('.bc-mp', meta), was = path && path.textContent;
      const LONG = '~/.local/state/workbench-redesign/qa/o-home/w117-n412d/workbench/spaces/nt-make-the-csv-export-page';
      let got = 'no path in the meta';
      if (path) {
        path.textContent = LONG;
        const t0 = performance.now();
        while (!wordclip.settled($('#dash')) && performance.now() - t0 < 4000) await sleep(20);
        got = [/^claude · (~\/)?…\/(.+\/)?nt-make-the-csv-export-page$/.test(meta.textContent), path.title, path.getBoundingClientRect().right <= meta.getBoundingClientRect().right + 0.5, path.dataset.wclip || ''];
        path.textContent = was;
      }
      check('W119e: a session card\'s meta keeps its folder\'s end: its program, then the path giving up its middle ("claude · ~/…/spaces/nt-make-the-csv-export-page"), whole in its title',
        got, [true, LONG, true, 'path']);
    }
    const markOf = c => (c.classList.contains('drop-ok') ? 'ok' : c.classList.contains('drop-refused') ? 'refused' : c.classList.contains('drop-no') ? 'no' : '');
    const left = () => [document.querySelectorAll('#host .drop-ok, #host .drop-refused, #host .drop-no, #host .drop-over').length, document.querySelectorAll('#host [data-drop]').length,
      document.querySelectorAll('#host .lane-head[data-drop-title]').length];
    async function marks(id) {
      const card = $(`#host .bcard[data-id="${id}"]`), dt = new DataTransfer();
      card.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
      await sleep(40);
      const cols = [...card.closest('.ep-sec').querySelectorAll('.ep-col')];
      const got = Object.fromEntries(cols.map(c => { const head = c.querySelector('.lane-head'); return [c.dataset.lane, [markOf(c), head ? head.dataset.drop || '' : '', c.classList.contains('drop-refused') ? head.title : '']]; }));
      return { got, card, dt };
    }
    const end = async ({ card, dt }) => { (card.isConnected ? card : $(`#host .bcard[data-id="${card.dataset.id}"]`)).dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: dt })); await sleep(40); };
    const pick = (got, lanes) => Object.fromEntries(lanes.filter(l => l in got).map(l => [l, got[l]]));

    const todo = await marks('j:SBX-27');
    check('a To Do issue of yours dragged: the working lanes say which button Start session gets, the review lanes to start it first, the rest dim, before any drop',
      pick(todo.got, ['todo', 'research', 'implementing', 'verifying', 'awaiting-review', 'in-review', 'merged', 'done', 'parked']), {
        todo: ['', '', ''], research: ['ok', 'Research only…', ''], implementing: ['ok', 'Start session…', ''], verifying: ['ok', 'Start session…', ''],
        'awaiting-review': ['refused', 'Start it first', 'Start it first, from its card'], 'in-review': ['refused', 'Start it first', 'Start it first, from its card'],
        merged: ['no', '', ''], done: ['no', '', ''], parked: ['no', '', ''] });
    width(900); resized(); await sleep(60);
    // Z5-10: the labels sit in the row of names, in the name's place, over no card; columns at their least (162px) show them whole
    const nameOf = c => c.closest('.ep-sec').querySelector(`.ep-names > .bd-col[data-lane="${c.dataset.lane}"] > .bd-col-name`);
    const refusedOpen = [...document.querySelectorAll('#host .ep-col.drop-refused:not(.folded)')];
    const inRow = refusedOpen.map(c => { const n = nameOf(c), a = n && getComputedStyle(n, '::after'); return [c.dataset.lane, a ? a.content : 'none', n ? getComputedStyle(n.querySelector('.lane-name')).display : '', `"${c.querySelector('.lane-head').dataset.drop}"`]; });
    const overCard = refusedOpen.filter(c => { const n = nameOf(c), card = c.querySelector('.bcard'); if (!n || !card) return false; const r = n.getBoundingClientRect(), k = card.getBoundingClientRect(); return r.bottom > k.top + 0.5 && r.top < k.bottom; }).map(c => c.dataset.lane);
    const font = document.createElement('canvas').getContext('2d');
    const cut = refusedOpen.filter(c => { const n = nameOf(c); if (!n) return true; const a = getComputedStyle(n, '::after'); font.font = `${a.fontWeight} ${a.fontSize} ${a.fontFamily}`;
      const cs = getComputedStyle(n), mark = n.querySelector('.lane-mark'), markW = mark && getComputedStyle(mark).display !== 'none' ? mark.getBoundingClientRect().width + (parseFloat(cs.columnGap) || 0) : 0;
      const room = n.parentElement.getBoundingClientRect().width - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) - markW;
      return font.measureText(c.querySelector('.lane-head').dataset.drop).width + parseFloat(a.paddingLeft) + parseFloat(a.paddingRight) > room; }).map(c => c.dataset.lane);
    const cellLabels = refusedOpen.filter(c => getComputedStyle(c.querySelector('.lane-head'), '::after').content !== 'none').map(c => c.dataset.lane);
    check('Z5-10: at its least width each open lane that refuses the card says why in its name\'s place in the row of names, whole, over no card, and nothing in the cell',
      [refusedOpen.length > 0, inRow.filter(([, c, d, want]) => c !== want || d !== 'none').map(([l]) => l), overCard, cut, cellLabels], [true, [], [], [], []]);
    width(2560); resized(); await sleep(60);
    await end(todo);
    check('dragend clears every mark, label and drag tooltip', left(), [0, 0, 0]);

    const impl = await marks('t:SBX-12');
    const moveTo = l => ['ok', `Move to ${dashutil.lanes().find(x => x.id === l).name}`, ''];
    const want = { todo: ['ok', 'Back to To Do', ''], implementing: ['', '', ''], merged: ['ok', 'Move & clean up', ''], done: ['ok', 'Mark done & clean up', ''] };
    for (const l of ['research', 'verifying', 'awaiting-review', 'in-review', 'parked']) want[l] = moveTo(l);
    if ('staging' in impl.got) want.staging = ['refused', 'Follows Jira', dashutil.stagingFollows()];
    check('a ticket in Implementing dragged: each lane says what a drop does there, the staged lane why it takes none',
      pick(impl.got, Object.keys(want)), want);
    // r23, as Z5-10 has it: folded strips show no label at all, even under the card; their outline and tooltip say it
    const folded = [...impl.card.closest('.ep-sec').querySelectorAll('.ep-col.folded')].filter(c => c.classList.contains('drop-ok'));
    const labelOf = c => [getComputedStyle(c.querySelector('.lane-head'), '::after').content, getComputedStyle(nameOf(c), '::after').content].filter(v => v !== 'none' && v !== 'normal').join();
    const parked = folded.find(c => c.dataset.lane === 'parked'), pr = parked && parked.getBoundingClientRect();
    if (parked) parked.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: impl.dt, clientX: pr.left + pr.width / 2, clientY: pr.top + 40 }));
    await sleep(40);
    check('Z5-10: folded strips that take the card draw no label, the one under the card neither; it is outlined, and its name\'s tooltip says what a drop does',
      [folded.length >= 2, folded.filter(c => labelOf(c)).map(c => c.dataset.lane), parked && parked.classList.contains('drop-over'), parked && getComputedStyle(parked).borderTopStyle, parked && nameOf(parked).title],
      [true, [], true, 'solid', 'Move to Parked']);
    {
      const open = impl.card.closest('.ep-sec').querySelector('.ep-col.drop-ok:not(.folded)'), n = open && nameOf(open), a = n && getComputedStyle(n, '::after');
      check('Z5-10: an open lane that takes the card says it in its name\'s place, the count hidden', [a && a.content, n && getComputedStyle(n.querySelector('.lane-count')).display], [`"${open && open.querySelector('.lane-head').dataset.drop}"`, 'none']);
      // r27: the head's notes (To Do's +) give way by the .labelled class, not by a :has() rule
      const todoHead = impl.card.closest('.ep-sec').querySelector('.ep-names > .bd-col[data-lane="todo"]'), add = todoHead && todoHead.querySelector('.lane-add');
      check('r27: a labelled head hides its notes by .labelled (To Do\'s + gone while it says Back to To Do)',
        [!!todoHead && todoHead.classList.contains('labelled'), add ? getComputedStyle(add).display : 'no +'], [true, add ? 'none' : 'no +']);
    }
    check('the fixture has the staged lane', 'staging' in impl.got, true);
    await end(impl);

    // w127b: a search that leaves a To Do card keeps To Do's + in its place, off, saying why
    {
      const todoCard = $('#host .ep-col[data-lane="todo"] .bcard[data-id^="t:"], #host .ep-col[data-lane="todo"] .bcard[data-id^="j:"]'), search = $('#host .bd-search-in');
      const key = todoCard && (todoCard.querySelector('[data-key]') || {}).dataset;
      check('a To Do card and the search to narrow to it', [!!todoCard, !!search, !!(key && key.key)], [true, true, true]);
      if (todoCard && search && key && key.key) {
        search.value = key.key;
        search.dispatchEvent(new Event('input', { bubbles: true }));
        await until(() => CB.dash.filters().query === key.key, 8000, 'the search set');
        await sleep(60);
        const add = $('#host .ep-names > .bd-col[data-lane="todo"] .lane-add');
        check('a search on: To Do\'s + in its place, off, "Clear the filter to add a ticket", a click doing nothing',
          add && [add.disabled, add.title, (add.click(), !!document.querySelector('.modal, .dlg:not(.hidden)'))], [true, 'Clear the filter to add a ticket', false]);
        search.value = '';
        search.dispatchEvent(new Event('input', { bubbles: true }));
        await until(() => CB.dash.filters().query === '', 8000, 'the search cleared');
        await sleep(60);
        const again = $('#host .ep-names > .bd-col[data-lane="todo"] .lane-add');
        check('the search cleared: To Do\'s + on again', again && [again.disabled, again.title === 'Clear the filter to add a ticket'], [false, false]);
      }
    }

    const review = await marks('t:SBX-16');
    check('a ticket in review with an open PR dragged: To Do says to close its PRs first', review.got.todo, ['refused', 'Close its open PRs first', 'Close its open PRs first']);
    await end(review);

    const sess = await marks('s:adhoc-1');
    const own = $('#host .bcard[data-id="s:adhoc-1"]').closest('.ep-col').dataset.lane;
    const sessWant = Object.fromEntries(Object.keys(sess.got).map(l => [l, l === own ? ['', '', ''] : l === 'parked' ? ['ok', 'Park', ''] : l === 'done' ? ['ok', 'Dismiss from the board', ''] : ['no', '', '']]));
    check('a session of no ticket dragged: Parked and Done say what a drop does, every other lane dims with no words', sess.got, sessWant);
    await end(sess);
    check('after every drag no mark is left and nothing was sent', [left(), sent], [[0, 0, 0], []]);

    Object.assign(DASHBOARD, JSON.parse(keep));
    window.fetch = realFetch; window.api = realApi;
    width(1400); resized();
    CB.dash.refresh();
    await sleep(80);
  }

  // ---- Home's states on the Board: a stopped workspace is red and counted apart, ask or no ask; a
  // workspace yours, or with an ask open while its agent works, needs you; one at work is working
  async function stoppedApart() {
    const keep = JSON.stringify(DASHBOARD), invKept = CB.inventory, asksKept = CB.asks;
    const ws = key => '/tmp/ws/' + key;
    const tk = (key, sessions) => ticket(key, 'implementing', 'In Progress', { space: { exists: true, path: ws(key) }, sessions });
    DASHBOARD.tickets = [tk('SBX-41', [session('s41', 'exited')]), tk('SBX-42', [session('s42', 'idle', 'your turn')]),
      tk('SBX-43', [session('s43', 'working', 'responding')]), tk('SBX-44', [session('s44', 'working', 'responding')])];
    const items = { 'SBX-41': { step: { tone: 'fail', word: 'Stopped' } }, 'SBX-42': { step: { actor: 'you', tone: 'you', word: 'Review' } },
      'SBX-43': { agentWorking: true, step: { actor: 'agent', tone: 'work', word: 'Implementing' } }, 'SBX-44': { agentWorking: true, step: { actor: 'agent', tone: 'work', word: 'Implementing' } } };
    // a42: the ask a turn that ended raises, which is your turn, not a question (N-15)
    const asks = [{ id: 'a41', kind: 'question', workspace: ws('SBX-41') }, { id: 'a42', kind: 'turn', workspace: ws('SBX-42') }, { id: 'a43', kind: 'decision', workspace: ws('SBX-43') }];
    const inv = () => Object.entries(items).filter(([key]) => DASHBOARD.tickets.some(t => t.key === key)).map(([key, it]) => ({ path: ws(key), key, ticket: true, ...it }));
    CB.inventory = { get: p => inv().find(i => i.path === p) || null, all: inv, asks: () => asks };
    CB.asks = { list: () => asks };
    width(1240); resized();
    CB.dash.refresh();
    await until(() => $('#host .bd-chip[data-state="stopped"]'));
    const chips = () => [...document.querySelectorAll('#host .bd-chips .bd-chip[data-state]')].map(e => e.innerText.replace(/\s+/g, ' ').trim());
    const edge = key => { const c = $(`#host .bcard[data-id="t:${key}"]`); return c ? [...c.classList].filter(k => k.startsWith('st-')) : 'not on the page'; };
    check('the Board counts as Home does: need you, then stopped, then working', chips(), ['2 need you', '1 stopped', '1 working']);
    check('a stopped card is red ask or no ask; yours with a turn ended light orange; an ask open while the agent works full orange; at work blue',
      ['SBX-41', 'SBX-42', 'SBX-43', 'SBX-44'].map(edge), [['st-stopped'], ['st-turn'], ['st-waiting'], ['st-working']]);
    const probe = document.createElement('i');
    probe.style.color = 'var(--fail)';
    document.body.append(probe);
    const red = getComputedStyle(probe).color, stopCard = $('#host .bcard[data-id="t:SBX-41"]'), stopMark = $('.dk-st', stopCard);
    probe.remove();
    const dockSays = key => { const m = $(`#host .bcard[data-id="t:${key}"] .dk-st`); return m ? [m.classList.contains('dk-chip') ? 'chip' : 'quiet', m.textContent] : 'none'; };
    check('r21: a stopped card has no left edge; its dock says Stopped beside the error red\'s dot (Z8-21)',
      [getComputedStyle(stopCard).boxShadow, stopMark && stopMark.textContent, stopMark && getComputedStyle(stopMark, '::before').backgroundColor === (() => { const p = document.createElement('i'); p.style.backgroundColor = 'var(--fail)'; document.body.append(p); const c = getComputedStyle(p).backgroundColor; p.remove(); return c; })()], ['none', 'Stopped', true]);
    {
      // Z5-16: the Stopped chip's words and a card's status words read at 4.5:1 at least, over their own fill over the card
      const rgba = c => { const srgb = /^color\(srgb/.test(c), n = (c.match(/[\d.]+/g) || []).map(Number), k = srgb ? 255 : 1; return { r: n[0] * k, g: n[1] * k, b: n[2] * k, a: n.length > 3 ? n[3] : 1 }; };
      const over = (t, u) => ({ r: t.r * t.a + u.r * (1 - t.a), g: t.g * t.a + u.g * (1 - t.a), b: t.b * t.a + u.b * (1 - t.a), a: 1 });
      const lum = c => { const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b); };
      const ratio = (x, y) => { const [hi, lo] = [lum(x), lum(y)].sort((p, q) => q - p); return (hi + 0.05) / (lo + 0.05); };
      const contrast = el => { const card = el.closest('.bcard'), bg = over(rgba(getComputedStyle(el).backgroundColor), rgba(getComputedStyle(card).backgroundColor)); return ratio(over(rgba(getComputedStyle(el).color), bg), bg); };
      // a status pill as a card off its lane wears one (dashboard.js cardHTML's note), put on the stopped card to measure
      const pill = document.createElement('span');
      pill.className = 'bc-status';
      pill.textContent = 'merged';
      ($('.bc-id', stopCard) || stopCard).append(pill);
      check('Z5-16: the Stopped chip and a card\'s status pill read at 4.5:1 at least', [!!stopMark && contrast(stopMark) >= 4.5, contrast(pill) >= 4.5], [true, true]);
      pill.remove();
    }
    check('r21: each card\'s dock says its one state: Stopped, Your turn (its turn\'s ask open too, N-15), Asks you for the ask open while its agent works, working in quiet words',
      ['SBX-41', 'SBX-42', 'SBX-43', 'SBX-44'].map(dockSays), [['chip', 'Stopped'], ['chip', 'Your turn'], ['chip', 'Asks you'], ['quiet', 'working']]);
    const stopChip = $('#host .bd-chip[data-state="stopped"]');
    check('the stopped chip\'s tooltip says what stopped means and what a click does', stopChip.title, '1 stopped: the agent stopped, nothing moves until you resume it. Click shows only these.');
    stopChip.click();
    await sleep(60);
    const shownCards = () => [...document.querySelectorAll('#host .bcard')].filter(c => c.getClientRects().length).map(c => c.dataset.id);
    check('the stopped chip pressed shows the stopped card alone', [shownCards(), $('#host .bd-chip[data-state="stopped"]').getAttribute('aria-pressed')], [['t:SBX-41'], 'true']);
    $('#host .bd-chip[data-state="stopped"]').click();
    await sleep(60);
    $('#host .bd-chip[data-state="waiting"]').click();
    await sleep(60);
    check('the need-you chip pressed shows yours and the one with a decision open, not the stopped one', shownCards().sort(), ['t:SBX-42', 't:SBX-43']);
    $('#host .bd-chip[data-state="waiting"]').click();
    await sleep(60);
    DASHBOARD.tickets = DASHBOARD.tickets.filter(t => t.key !== 'SBX-41');
    CB.dash.refresh();
    await until(() => !$('#host .bcard[data-id="t:SBX-41"]'));
    check('with no workspace stopped the Board keeps the stopped chip at 0, off, saying why; the others keep their place (SBX-41\'s ask, its card gone, is the "+1" Home counts too) (w127b)',
      [(c => c && [c.disabled, c.title])($('#host .bd-chip[data-state="stopped"]')), chips()], [[true, 'No card is stopped'], ['2 need you +1', '0 stopped', '1 working']]);
    CB.inventory = invKept;
    if (asksKept) CB.asks = asksKept; else delete CB.asks;
    Object.assign(DASHBOARD, JSON.parse(keep));
    width(1400); resized();
    CB.dash.refresh();
    await sleep(80);
  }

  // ---- MO-board-1..4, 7: the Board's live changes move, through the page's own redraw: the chips'
  // numbers and the Stopped chip, cards to another lane or place, a card's edge and step chip, a
  // drag's lanes, a section and Show older; never a card under drag; nothing under reduced motion
  async function motion() {
    const keep = JSON.stringify(DASHBOARD), invKept = CB.inventory, asksKept = CB.asks;
    const ws = key => '/tmp/ws/' + key, items = {};
    const tk = (key, lane, s, extra = {}) => ticket(key, lane, 'In Progress', { space: { exists: true, path: ws(key) }, sessions: [s], ...extra });
    const inv = () => Object.entries(items).filter(([key]) => DASHBOARD.tickets.some(t => t.key === key)).map(([key, it]) => ({ path: ws(key), key, ticket: true, ...it }));
    CB.inventory = { get: p => inv().find(i => i.path === p) || null, all: inv, asks: () => [] };
    CB.asks = { list: () => [] };
    const WORK = { agentWorking: true, step: { actor: 'agent', tone: 'work', word: 'Implementing' } }, STOP = { step: { tone: 'fail', word: 'Stopped' } };
    const at = (key, it, lane, state) => { items[key] = it; const t = DASHBOARD.tickets.find(x => x.key === key); t.sessions = [session('s' + key, state, state === 'working' ? 'responding' : '')]; if (lane) t.status = t.column = lane; };
    Object.assign(items, { 'SBX-51': WORK, 'SBX-52': WORK, 'SBX-53': WORK, 'SBX-54': { ...WORK, stage: { steps: [{ label: 'QA', cur: true }] } }, 'SBX-55': STOP, 'SBX-56': WORK });
    DASHBOARD.tickets = ['SBX-51', 'SBX-52', 'SBX-53', 'SBX-54'].map(k => tk(k, 'implementing', session('s' + k, 'working', 'responding')))
      .concat([tk('SBX-55', 'implementing', session('sSBX-55', 'exited')), tk('SBX-56', 'verifying', session('sSBX-56', 'working', 'responding')),
        ticket('SBX-57', 'done', 'Done', { completed: '2026-01-05' }), ticket('SBX-58', 'done', 'Done', { completed: ago(60) }), ticket('SBX-60', 'in-review', 'In Review')]);
    DASHBOARD.todo.issues = [{ key: 'SBX-59', summary: 'Drag me', type: 'Story', status: 'To Do', category: 'new', mine: true }];
    DASHBOARD.untracked.issues = [];
    DASHBOARD.devEnv = null;
    let n = 0;
    const redraw = async ok => { DASHBOARD.redraw = ++n; CB.dash.refresh(); return upon(ok); };
    const card = key => $(`#host .bcard[data-id="t:${key}"]:not(.mo-ghost)`), ghost = sel => $(`#host ${sel}.mo-ghost`);
    const chip = st => $(`#host .bd-chips .bd-chip[data-state="${st}"]:not(.mo-ghost)`);
    const chips = () => [...document.querySelectorAll('#host .bd-chips .bd-chip[data-state]:not(.mo-ghost)')].map(e => e.innerText.replace(/\s+/g, ' ').trim());
    const laneOf = key => { const c = card(key); return c ? c.closest('.ep-col').dataset.lane : ''; };
    const edgeTimes = key => card(key).getAnimations().filter(a => a.transitionProperty === 'box-shadow').map(ms);
    width(2560); resized();
    await redraw(() => card('SBX-58') && chip('stopped'));
    check('MO-board: the motion cases\' cards and chips are drawn', [chips(), laneOf('SBX-56'), laneOf('SBX-58')], [['0 need you', '1 stopped', '5 working'], 'verifying', 'done']);
    motionOn(true);

    // MO-board-1, 3: a stopped agent working again: the numbers cross-fade, Stopped stays at 0, off (w127b), the edge eases to blue
    at('SBX-55', WORK, '', 'working');
    await redraw(() => chips().join() === '0 need you,0 stopped,6 working');
    check('MO-board-1: a chip\'s number is the new one at once and cross-fades over --motion-fade, and its box keeps its width (tabular figures)',
      [chip('working').innerText.replace(/\s+/g, ' ').trim(), times($('.bd-cn', chip('working'))), getComputedStyle($('.bd-cn', chip('working'))).fontVariantNumeric, chip('working').getAnimations().length], ['6 working', [100], 'tabular-nums', 0]);
    check('MO-board-1: Stopped at 0 stays in its place, off, its number cross-fading over --motion-fade; no ghost leaves (w127b)',
      [chip('stopped').disabled, times($('.bd-cn', chip('stopped'))), !!ghost('.bd-chip[data-state="stopped"]')], [true, [100], false]);
    const dockWord = $('.dk-st .dk-w', card('SBX-55'));
    check('MO-board-3 (r21): a card\'s dock says its new state at once, the words cross-fading over --motion-fade as its chip eases to its width over --motion-size; no edge eases',
      [card('SBX-55').classList.contains('st-working'), dockWord && dockWord.textContent, times(dockWord), edgeTimes('SBX-55')], [true, 'working', [100, 170], []]);
    await settle();
    check('MO-board-1: once it ends the ghost is gone', ghost('.bd-chip[data-state="stopped"]'), null);

    // MO-board-1: a card stops: Stopped, there all along, turns on, its number cross-fading
    at('SBX-53', STOP, '', 'exited');
    await redraw(() => chip('stopped') && !chip('stopped').disabled);
    const inn = chip('stopped');
    check('MO-board-1: Stopped turns on in its place, its number cross-fading over --motion-fade; nothing comes in by its width (w127b)',
      [chips(), times($('.bd-cn', inn)), inn.getAnimations().map(a => a.effect.getKeyframes()[0].width || '').filter(Boolean)], [['0 need you', '1 stopped', '5 working'], [100], []]);
    await settle();

    // MO-board-3: the stage of a card's workspace changes: its step chip's words cross-fade and it eases to its width; its age never moves
    items['SBX-54'] = { ...WORK, stage: { steps: [{ label: 'Research', cur: true }] } };
    await redraw(() => $('.bc-step', card('SBX-54')) && $('.bc-step', card('SBX-54')).textContent === 'Research');
    const step = $('.bc-step', card('SBX-54'));
    check('MO-board-3: a step chip\'s new words are there at once, fading in over --motion-fade while its box eases over --motion-size; the age moves not',
      [step.textContent, times(step), card('SBX-54').querySelectorAll('[data-t]').length > 0, [...card('SBX-54').querySelectorAll('[data-t]')].flatMap(e => e.getAnimations()).length], ['Research', [100, 170], true, 0]);
    await settle();

    // MO-board-2: a card goes to another lane: it slides there from its old place (CB.motion.move), and the cards under it slide up
    const before = [...card('SBX-51').closest('.lane-body').querySelectorAll('.bcard')].map(c => c.dataset.id), below = before.slice(before.indexOf('t:SBX-51') + 1);
    const was = card('SBX-51').getBoundingClientRect();
    at('SBX-51', WORK, 'verifying', 'working');
    await redraw(() => laneOf('SBX-51') === 'verifying');
    const slid = below.map(id => $(`#host .bcard[data-id="${id}"]:not(.mo-ghost)`)).filter(Boolean), from = card('SBX-51').getBoundingClientRect();
    check('MO-board-2: a card moved to another lane is in it at once and slides there from its old place over --motion-size, on translate; no ghost is left',
      [laneOf('SBX-51'), times(card('SBX-51')), Math.abs(from.left - was.left) <= 1 && Math.abs(from.top - was.top) <= 1, card('SBX-51').getAnimations().map(a => Object.keys(a.effect.getKeyframes()[0]).includes('translate')), ghost('.bcard[data-id="t:SBX-51"]')],
      ['verifying', [170], true, [true], null]);
    check('MO-board-2: the cards under it slide up to their places over --motion-size', [below.length > 0, slid.map(c => times(c).join())], [true, below.map(() => '170')]);
    await settle();

    // MO-board-2, 4: under a drag no card moves of itself, while the lanes' marks and labels fade in over --motion-fast (the
    // review lane, SBX-60's, refusing a To Do issue Jira has in To Do)
    const dt = new DataTransfer();
    $('#host .bcard[data-id="j:SBX-59"]').dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
    await upon(() => $('#host .ep-col.drop-no') && $('#host .ep-col.drop-refused:not(.folded)'));
    const dim = $('#host .ep-col.drop-no'), ok = $('#host .ep-col.drop-refused:not(.folded)');
    const labelOf = c => { const n = c && c.closest('.ep-sec').querySelector(`.ep-names > .bd-col[data-lane="${c.dataset.lane}"] > .bd-col-name`); return n ? n.getAnimations({ subtree: true }).filter(a => a.effect.pseudoElement === '::after' && a.animationName).map(a => [a.animationName, ms(a)]) : []; };
    check('MO-board-4: a lane that takes no card dims over --motion-fast; one that refuses it with words changes its border over --motion-fast and its label fades in over --motion-fast',
      [dim && dim.getAnimations().filter(a => a.transitionProperty === 'opacity').map(ms), getComputedStyle(dim).transitionDuration, ok && ok.getAnimations().filter(a => a.transitionProperty === 'border-top-color').map(ms), labelOf(ok)],
      [[120], '0.12s, 0.12s, 0.12s', [120], [['bd-drop-in', 120]]]);
    await settle();
    at('SBX-56', WORK, 'implementing', 'working');
    await redraw(() => laneOf('SBX-56') === 'implementing');
    check('MO-board-2: a card that changes lane while one is dragged just changes: no card moves', [...document.querySelectorAll('#host .bcard')].flatMap(c => c.getAnimations()).length, 0);
    $('#host .bcard[data-id="j:SBX-59"]').dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: dt }));
    await sleep(40);
    await settle();

    // MO-board-7: a lane collapses and expands by its height (CB.motion.resize), its content clipped to it
    const sec = () => $('#host .ep-sec:not(.mo-ghost)');
    const heightFrom = () => sec().getAnimations().map(a => [ms(a), Math.round(parseFloat(a.effect.getKeyframes()[0].height)), a.effect.getKeyframes()[0].overflow]);
    const tall = Math.round(sec().getBoundingClientRect().height);
    $('.ep-fold', sec()).click();
    await upon(() => sec().classList.contains('folded'));
    check('MO-board-7: a lane collapsed is collapsed at once, its header alone with its counts, its height easing from what it was over --motion-size, clipped',
      [$('.ep-cols', sec()).children.length, $('.ep-names', sec()).children.length > 0, heightFrom()], [0, true, [[170, tall, 'clip']]]);
    await settle();
    const short = Math.round(sec().getBoundingClientRect().height);
    $('.ep-fold', sec()).click();
    await upon(() => !sec().classList.contains('folded'));
    check('MO-board-7: expanded, its cells are there at once and its height eases from the collapsed lane\'s over --motion-size, clipped',
      [$('.ep-cols', sec()).children.length > 0, heightFrom(), short < tall], [true, [[170, short, 'clip']], true]);
    await settle();

    // MO-board-7: Show older: the older cards grow into the Done lane, and shut out of it again
    $('#host [data-act="older"]').click();
    await upon(() => card('SBX-57'));
    check('MO-board-7: Show older: an older card is there at once and grows in: a fade over --motion-fast, its height from 0 over --motion-size',
      [laneOf('SBX-57'), times(card('SBX-57'))], ['done', [120, 170]]);
    await settle();
    $('#host [data-act="older"]').click();
    await upon(() => !card('SBX-57'));
    check('MO-board-7: and back: it leaves as a ghost in its place, fading while its height shuts', times(ghost('.bcard[data-id="t:SBX-57"]')), [120, 170]);
    await settle();

    // reduced motion: the same changes move nothing
    motionOn(false);
    at('SBX-53', WORK, 'verifying', 'working');
    items['SBX-54'] = { ...WORK, stage: { steps: [{ label: 'QA', cur: true }] } };
    await redraw(() => chip('stopped') && chip('stopped').disabled && laneOf('SBX-53') === 'verifying' && $('.bc-step', card('SBX-54')).textContent === 'QA');
    $('.ep-fold', sec()).click();
    await upon(() => sec().classList.contains('folded'));
    check('MO-board: under reduced motion the same changes move nothing, and the edge and the lanes have no transition',
      [moving($('#host')).map(a => a.animationName || a.transitionProperty || 'script'), getComputedStyle($('#host .bcard') || document.body).transitionDuration, !!ghost('.ep-cols')], [[], '0s', false]);
    $('.ep-fold', sec()).click();
    await until(() => !sec().classList.contains('folded'));

    CB.inventory = invKept;
    if (asksKept) CB.asks = asksKept; else delete CB.asks;
    Object.assign(DASHBOARD, JSON.parse(keep));
    delete DASHBOARD.redraw;
    width(1400); resized();
    CB.dash.refresh();
    await sleep(80);
  }

  // ---- W58-9, N-T10: the need-you chip counts what Home's Needs you counts on the Board (a session
  // card's own ask too) and says the rest, with no card here, as "+N"; a card's red edge and its red
  // "stopped" come from one state; a long no-ticket key gives way before its step chip does
  async function homeAgrees() {
    const keep = JSON.stringify(DASHBOARD), invKept = CB.inventory, asksKept = CB.asks;
    const ws = key => '/tmp/ws/' + key, tmux = { session: 'wb-x' };
    const tk = (key, sessions, extra = {}) => ticket(key, 'implementing', 'In Progress', { space: { exists: true, path: ws(key) }, sessions, ...extra });
    const LONG = 'nt-rework-the-invoice-export-pipeline-and-the-monthly-reports';
    DASHBOARD.tickets = [tk('SBX-61', [session('s61', 'idle', 'your turn')]), tk('SBX-62', [session('s62', 'working', 'responding')]),
      tk('SBX-63', [{ ...session('s63', 'exited'), tmux }]), tk('SBX-64', [{ ...session('s64', 'exited'), tmux }]), tk(LONG, [session('s65', 'working', 'responding')], { noTicket: true })];
    DASHBOARD.sessionBoard = {};
    DASHBOARD.sessions = [{ id: 'adhoc-2', agent: 'claude', state: 'waiting', detail: 'permission prompt', since: ago(5), lastActive: ago(5) }];
    DASHBOARD.todo.issues = [];
    DASHBOARD.untracked.issues = [];
    const items = { 'SBX-61': { step: { actor: 'you', tone: 'you', word: 'Review' } }, 'SBX-62': { agentWorking: true, step: { actor: 'agent', tone: 'work', word: 'Implementing' } },
      'SBX-63': { step: { tone: 'idle', word: 'Implementing' } }, 'SBX-64': { step: { tone: 'fail', word: 'Stopped' } },
      [LONG]: { agentWorking: true, step: { actor: 'agent', tone: 'work', word: 'Review' }, stage: { steps: [{ label: 'Review', cur: true }] } } };
    const asks = [{ id: 'q61', kind: 'question', workspace: ws('SBX-61') }, { id: 'q1', kind: 'question', session: 'adhoc-2' },
      { id: 'q2', kind: 'question' }, { id: 'q3', kind: 'review', workspace: '/tmp/rev/web-88' }];
    const inv = () => Object.entries(items).map(([key, it]) => ({ path: ws(key), key, ticket: true, ...it }));
    CB.inventory = { get: p => inv().find(i => i.path === p) || null, all: inv, asks: () => asks };
    CB.asks = { list: () => asks };
    width(1240); resized();
    CB.dash.refresh();
    await until(() => $('#host .bcard[data-id="s:adhoc-2"]') && $('#host .bcard[data-id="t:SBX-64"]'));
    const chip = st => $(`#host .bd-chips .bd-chip[data-state="${st}"]`), words = e => (e ? e.innerText.replace(/\s+/g, ' ').trim() : 'none');
    check('W58-9: need you counts the ticket at your step and the session card whose session asks, and adds " +2" for the asks with no card here (one of no workspace, one of a review space)',
      [words(chip('waiting')), chip('waiting').getAttribute('aria-label'), /\n\+2 need you with no card on the Board/.test(chip('waiting').title)], ['2 need you +2', '2 need you, 2 more with no card on the Board', true]);
    chip('waiting').click();
    await sleep(60);
    const shownCards = () => [...document.querySelectorAll('#host .bcard')].filter(c => c.getClientRects().length).map(c => c.dataset.id).sort();
    check('W58-9: pressed, it shows the cards it counts', shownCards(), ['s:adhoc-2', 't:SBX-61']);
    chip('waiting').click();
    await sleep(60);
    const mark = key => { const c = $(`#host .bcard[data-id="t:${key}"]`), m = c && c.querySelector('.dk-st'); return [[...c.classList].filter(k => k.startsWith('st-')), m ? m.dataset.state : '', m ? words(m.querySelector('.dk-w')) : '']; };
    check('W58-9: Stopped only on a card Home has stopped, which the chip counts; a session ended on a quiet workspace says ended, in quiet words',
      [mark('SBX-64'), mark('SBX-63'), words(chip('stopped'))], [[['st-stopped'], 'exited', 'Stopped'], [[], 'ended', 'ended'], '1 stopped']);
    const card = $(`#host .bcard[data-id="t:${LONG}"]`), step = card && card.querySelector('.bc-step'), key = card && card.querySelector('.bc-key');
    check('N-T10: on a 1280px laptop a long no-ticket key gives way before its step chip: the chip whole, the key cut',
      [step && step.textContent, step && step.scrollWidth <= step.clientWidth, key && key.scrollWidth > key.clientWidth], ['Review', true, true]);
    CB.inventory = invKept;
    if (asksKept) CB.asks = asksKept; else delete CB.asks;
    Object.assign(DASHBOARD, JSON.parse(keep));
    width(1400); resized();
    CB.dash.refresh();
    await sleep(80);
  }

  // notModified: a poll names the ETag of the data shown (tagged), and one the server answers 304
  // (api.SAME) tells no cb:dashboard and draws nothing anew, but cb:dashboard-same; a poll after it
  // names the same tag, and one after a changed answer names that answer's.
  // warn-dedupe: the refresh banner says each warning once with its count, its heading counts the
  // distinct ones, and past 3 lines the rest fold behind Show all N
  async function warnBanner() {
    const JQ = 'jq: parse error: Unfinished JSON term at EOF at line 36, column 5452';
    const show = async warnings => {
      DASHBOARD.refresh = { running: false, finishedAt: ago(1), trigger: 'manual', warnings };
      CB.dash.refresh();
      await until(() => { const b = $('#host .bb'); return b && !b.closest('.hidden') && b.textContent.includes(warnings[0].slice(0, 20)); }, 3000);
    };
    const read = () => {
      const b = $('#host .bb'), more = b.querySelector('.bb-more');
      return { title: b.querySelector('.bb-text b').textContent, lines: [...b.querySelectorAll('li')].filter(li => li.getClientRects().length).map(li => li.textContent),
        more: more ? [more.textContent, more.getAttribute('aria-expanded')] : null };
    };
    // 12 raw lines, as a server before the fold sent them (4 then 8 of one jq error)
    await show(Array(12).fill(JQ));
    check('warn-dedupe: 12 identical raw warnings show as one line with ×12 under "a warning"', read(), { title: 'Refresh finished with a warning', lines: [JQ + '×12'], more: null });
    // the server's folded lines, more than 3 of them, and a raw repeat of one
    await show([JQ + ' ×12', 'Jira is slow', 'gh: not logged in', 'twg failed', 'Jira is slow']);
    const folded = read();
    const more = $('#host .bb .bb-more');
    let reach = null, opened = null, closed = null;
    if (more) {
      more.scrollIntoView({ block: 'center' });
      const r = more.getBoundingClientRect(), x = r.left + r.width / 2, lands = y => { const t = document.elementFromPoint(x, y); return !!t && (t === more || more.contains(t)); };
      reach = [lands(r.top + r.height / 2 - 12 + 0.5), lands(r.top + r.height / 2 + 12 - 0.5)];
      more.click();
      await until(() => $('#host .bb .bb-more') && $('#host .bb .bb-more').getAttribute('aria-expanded') === 'true', 2000);
      opened = read();
      $('#host .bb .bb-more').click();
      await until(() => $('#host .bb .bb-more') && $('#host .bb .bb-more').getAttribute('aria-expanded') === 'false', 2000);
      closed = read();
    }
    check('warn-dedupe: 4 distinct warnings: the heading counts 4, 3 show and Show all 4 opens the rest; Show less folds them; the button takes 24px of clicks',
      [folded, reach, opened, closed],
      [{ title: 'Refresh finished with 4 warnings', lines: [JQ + '×12', 'Jira is slow×2', 'gh: not logged in'], more: ['Show all 4', 'false'] }, [true, true],
        { title: 'Refresh finished with 4 warnings', lines: [JQ + '×12', 'Jira is slow×2', 'gh: not logged in', 'twg failed'], more: ['Show less', 'true'] },
        { title: 'Refresh finished with 4 warnings', lines: [JQ + '×12', 'Jira is slow×2', 'gh: not logged in'], more: ['Show all 4', 'false'] }]);
    delete DASHBOARD.refresh;
    CB.dash.refresh();
    await until(() => !$('#host .bb') || !!$('#host .bb').closest('.hidden'), 3000);
  }

  async function notModified() {
    const real = window.api, asked = [], SAME = Object.freeze({ same: true });
    let reply = 'data', given = '', emits = 0, sames = 0;
    window.api = Object.assign(async (path, params, opts = {}) => {
      if (path !== 'dashboard') return real(path, params, opts);
      asked.push(opts.tagged ? opts.tagged.tag : null);
      if (reply === 'same') return SAME;
      given = opts.tagged.tag = '"t' + asked.length + '"';
      return real(path);
    }, { SAME });
    const offs = [CB.on('dashboard', () => emits++), CB.on('dashboard-same', () => sames++)];
    CB.dash.refresh();
    await until(() => emits === 1);
    const card = $('#host .bcard'), shown = given;
    reply = 'same';
    CB.dash.refresh();
    await until(() => sames === 1);
    await sleep(40);
    check('MO-perf-6: a poll the server answers 304 tells no cb:dashboard and redraws no card; it named the tag of the answer shown',
      [emits, sames, card === $('#host .bcard') && card.isConnected, asked.at(-1)], [1, 1, true, shown]);
    reply = 'data';
    CB.dash.refresh();
    await until(() => emits === 2);
    const next = given;
    CB.dash.refresh();
    await until(() => emits === 3);
    check('MO-perf-6: after a 304 the poll names the same tag; after a changed answer, that answer\'s', [asked.at(-2), asked.at(-1), next !== shown], [shown, next, true]);
    offs.forEach(off => off());
    window.api = real;
  }

  const write = () => { document.getElementById('out').textContent = JSON.stringify({ ...OUT, passed: `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}` }, null, 1); };
  try {
    for (const phase of [beforeTheProfile, board, laptop, twoRows, oneRow, modes, today, devEnvLine, drawerModes, fitting, dragStart, swimlanes, dockCards, targets, dragTargets, stoppedApart, homeAgrees, motion, warnBanner, notModified]) {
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
