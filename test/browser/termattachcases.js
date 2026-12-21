'use strict';
// termattachcases.js: the browser tests of when a session's terminal attaches, run in termattach.html
// (run.mjs). A workspace not laid out yet shows the Terminals and attaches once, at the pane's real box
// size; one opened with the Terminals hidden opens no terminal socket; the pane showing attaches its session by itself, with no prompt and
// nothing kept as consent, one socket at the size of the pane's box; but not under a pane maximized
// over it, only once that pane is restored. A tab switch keeps a WebGL renderer alive throughout. It writes {cases: [{label, ok, got, want}], error} into #out.
(async () => {
  const OUT = { cases: [] };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 8000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(20); } return true; }
  // waitFor: until for a wait the steps after it rely on (until fails loudly on a timeout)
  const waitFor = until;
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const tabs = () => [...document.querySelectorAll('#bTermTabs .term-tab')].map(t => t.dataset.name);
  const offer = () => $('#bTerm .term-view:not(.hidden) .term-offer');
  const settled = () => sleep(1200); // past the two-frame settle of the pane's box
  // frames(n): n frames drawn. A check that nothing happened waits for the frames the thing it rules
  // out would take: a frame callback asked for before ours runs before ours in a frame
  const frames = n => new Promise(r => { const f = () => (--n > 0 ? requestAnimationFrame(f) : r()); requestAnimationFrame(f); });
  // showPane and hidePane are the pane as app.js shows and hides it
  const showPane = () => { PANE.shown = true; CB.rpTabs.terminal.show(); };
  const hidePane = () => { CB.rpTabs.terminal.hide(); PANE.shown = false; };
  // openWorkspace is a workspace becoming the active one
  const openWorkspace = path => { PANE.ws = path; CB.emit('workspace', { path }); };

  async function hidden() {
    CB.emit('ready');
    openWorkspace('/ws/PROJ-5');
    await settled();
    check('a workspace opened with the Terminals hidden opens no terminal socket', SOCKETS, []);
    openWorkspace('/ws/PROJ-6');
    openWorkspace('/ws/PROJ-5');
    await settled();
    check('nor does going from workspace to workspace', SOCKETS, []);
  }

  async function shown() {
    const first = apputil.placeState({}, 'ws:/ws/PROJ-5').bottom;
    check('a workspace not laid out in this browser shows the Terminals at the bottom', [first.tab, first.shown], ['terminal', true]);
    showPane();
    await waitFor(() => SOCKETS.length);
    await settled();
    const box = $('#bTerm');
    check('and attaches its session by itself, once, at the real size of the pane\'s box, with no prompt',
      [SOCKETS, !!offer(), !!$('#bTerm [data-attach]')],
      [[{ name: 'api-sh', cols: Math.floor(box.clientWidth / 8), rows: Math.floor(box.clientHeight / 16) }], false, false]);
  }

  async function covered() {
    hidePane();
    openWorkspace('/ws/PROJ-6');
    await settled();
    check('another workspace\'s session stays unattached while its pane is hidden', SOCKETS.length, 1);
    PANE.max = 'right';
    showPane();
    await waitFor(() => tabs().length === 1);
    await settled();
    check('nor under a pane maximized over the Terminals', SOCKETS.length, 1);
    PANE.max = '';
    CB.emit('pane-max', { slot: '' });
    await waitFor(() => SOCKETS.length === 2);
    check('it attaches by itself once that pane is restored', SOCKETS.slice(1).map(s => s.name), ['PROJ-6-1']);
    check('and no consent is kept in this browser', mem.has('term.attached'), false);
  }

  // A tab switch must not leave the terminals without a WebGL renderer for a moment: the renderers
  // share one glyph atlas while one of them lives, and the next draws every glyph anew otherwise. The
  // hidden terminal's renderer is kept through the switch (perf r35): shown again soon it takes it
  // back, and none goes until 2 s after the last switch, one an idle slice.
  async function switched() {
    openWorkspace('/ws/PROJ-5');
    await waitFor(() => tabs().length === 2);
    // (renderers retired before go in an idle moment past the quiet; headless has none but timeouts)
    await waitFor(() => WEBGL.live <= 1, 8000);
    const sockets = SOCKETS.length, made = WEBGL.made;
    WEBGL.wentAt = [];
    for (const name of ['PROJ-5-1', 'api-sh', 'PROJ-5-1']) {
      $(`#bTermTabs .term-tab[data-name="${name}"]`).click();
      await waitFor(() => !!$(`#bTerm .term-view[data-name="${name}"]:not(.hidden)`));
      await sleep(600);
    }
    const during = [WEBGL.wentAt.slice(), WEBGL.made - made];
    await waitFor(() => WEBGL.live === 1, 8000);
    check('a tab switch keeps the hidden terminal\'s WebGL renderer (and the glyph atlas): shown again it takes it back, none goes within 2 s of a switch, then the hidden one\'s goes and one is left',
      [during, WEBGL.wentAt.slice(), WEBGL.live], [[[], 1], [2], 1]);
    check('and a session attaches once, however often its tab is shown', SOCKETS.length - sockets, 1);
    hidePane();
    await waitFor(() => WEBGL.live === 0, 8000);
    check('the hidden pane\'s renderer goes too, 2 s after it hid', WEBGL.live, 0);
  }

  // A session whose socket dropped while its workspace was away reconnects, once its workspace shows
  // again, at the size of the box it shows in by then: one resize of the session, not a reconnect at
  // the size from before and a resize at once after it (two SIGWINCHes, two redraws of the program).
  async function reconnected() {
    showPane();
    openWorkspace('/ws/PROJ-5');
    await settled();
    const name = $('#bTerm .term-view:not(.hidden)').dataset.name, box = $('#bTerm');
    const before = Math.floor(box.clientWidth / 8);
    openWorkspace('/ws/PROJ-6');
    await settled();
    LIVE.get(name).onclose();
    await sleep(0);
    $('#host').style.width = '480px';
    const sockets = SOCKETS.length;
    openWorkspace('/ws/PROJ-5');
    await waitFor(() => SOCKETS.length > sockets);
    const again = SOCKETS.slice(sockets);
    check('a session dropped while its workspace was away reconnects, shown again, at the size its box has by then',
      [again.map(s => s.name), again[0].cols, again[0].rows, again[0].cols !== before],
      [[name], Math.floor(box.clientWidth / 8), Math.floor(box.clientHeight / 16), true]);
    $('#host').style.width = '';
  }

  // A long-lived tab: the renderers' shared glyph atlas grows with every glyph in every colour drawn,
  // and a renderer made for a terminal that shows uploads all of it (seconds, then the tab's memory,
  // after hours of an agent's colours). Once the atlas passes its limit the shown terminal's renderer
  // is made anew on an atlas of its own, so what a show attaches to stays under the limit however much
  // was drawn; and a terminal's own figures (bytes while hidden, its write backlog) go with its show.
  async function atlas() {
    const LIMIT = 2 * 2048 * 2048;
    const shownSaid = [];
    CB.on('term-perf', d => { if (d.type === 'shown') shownSaid.push(d); });
    showPane();
    openWorkspace('/ws/PROJ-5');
    await settled();
    const made = WEBGL.made;
    WEBGL.grow(1024);
    await frames(2); // a renewal is asked for as the page is added, for the next frame
    check('an atlas under its limit keeps its renderer', [WEBGL.made - made, CB.term.perf.counts().atlasRenewed], [0, 0]);
    const seen = [];
    for (const pages of [4, 40]) {
      for (let i = 0; i < pages; i++) WEBGL.grow(2048);
      await sleep(100);
      openWorkspace('/ws/PROJ-6');
      await settled();
      openWorkspace('/ws/PROJ-5');
      await settled();
      const c = CB.term.perf.counts();
      seen.push([c.atlasPx <= LIMIT, ATLAS.reduce((n, p) => n + p.width * p.height, 0) <= LIMIT, WEBGL.live]);
    }
    check('past its limit the shown terminal gets a renderer on a new atlas: a show after 4 or 40 big pages drawn attaches to one under the limit, its own renderer and the one the switch kept for the hidden terminal living',
      [seen, CB.term.perf.counts().atlasRenewed >= 2], [[[true, true, 2], [true, true, 2]], true]);
    const name = $('#bTerm .term-view:not(.hidden)').dataset.name;
    openWorkspace('/ws/PROJ-6');
    await settled();
    const bytes = new Uint8Array(1 << 20);
    for (let i = 0; i < 3; i++) LIVE.get(name).onmessage({ data: bytes.buffer });
    shownSaid.length = 0;
    openWorkspace('/ws/PROJ-5');
    await settled();
    const said = shownSaid.find(d => d.name === name);
    check('a terminal shown again tells the bytes it got while hidden, and its write backlog', said && said.show, { hiddenBytes: 3 << 20, backlog: null });
    shownSaid.length = 0;
    openWorkspace('/ws/PROJ-6');
    await settled();
    openWorkspace('/ws/PROJ-5');
    await settled();
    const again = shownSaid.find(d => d.name === name);
    check('and counts afresh from each show', again && again.show && again.show.hiddenBytes, 0);
  }

  // paused: a terminal shown again while xterm.js still sees it out of view (its observer has not
  // said otherwise yet) gets its renderer resized in a frame, with nothing left queued for an idle
  // callback that would run it whole; a hidden workspace's terminal is not fitted while it hides, a
  // kept one not in the click that shows it.
  async function paused() {
    showPane();
    openWorkspace('/ws/PROJ-5');
    await settled();
    const term = TERMS.find(t => t.el && t.el.isConnected && t.el.checkVisibility());
    const sock = LIVE.get(term.el.closest('.term-view').dataset.name);
    sock.readyState = WebSocket.OPEN;
    sock.onopen();
    openWorkspace('/ws/PROJ-6');
    await settled();
    const rs = term._core._renderService;
    rs._isPaused = true;
    term.cols = 10;
    const before = term.resized, inFrame = term.inFrame;
    window.dispatchEvent(new Event('resize'));
    // a refit comes from the pane's ResizeObserver, after the frame it is told in, two frames on (the
    // observer's callback runs after the frame callbacks): the fourth frame of ours runs after it
    await frames(5);
    check('a hidden workspace\'s terminal is not fitted while it hides', [term.cols, rs._pausedResizeTask._queue.tasks.length], [10, 0]);
    openWorkspace('/ws/PROJ-5');
    const sync = term.cols;
    await settled();
    check('shown again while xterm still sees it out of view: fitted in a frame, not in the click, its renderer resized there, and no resize left for an idle callback',
      [sync, term.cols > 10, term.resized - before, term.inFrame - inFrame, rs._pausedResizeTask._queue.tasks.length], [10, true, 1, 1, 0]);
    rs._isPaused = false;
  }

  // idle: an xterm idle task that runs long names itself (which task, whose terminal), so a recorded
  // switch says more than xterm's _process; one under 50 ms is not kept, and a task's answer (true: run
  // it again) is kept. Time runs on only as a task says (performance.now is the page's, skewed).
  async function idle() {
    const said = [];
    CB.on('term-perf', d => { if (d.type === 'idle') said.push(d); });
    const term = TERMS.find(t => t.el && t.el.isConnected && t.el.checkVisibility());
    const name = term && term.el.closest('.term-view').dataset.name;
    const real = performance.now.bind(performance);
    let skew = 0, runs = 0;
    performance.now = () => real() + skew;
    try {
      const resize = term._core._renderService._pausedResizeTask._queue, clean = term._core._bufferService.buffers.normal._memoryCleanupQueue;
      resize.enqueue(() => { skew += 4254; return false; });
      clean.enqueue(() => { skew += 10; return ++runs < 3; });
      resize.run();
      clean.run();
    } finally { performance.now = real; }
    const kept = CB.term.perf.idle().map(d => [d.task, d.ms, d.name, d.shown]);
    check('a long xterm idle task is named: the resize queued while out of view, 4254 ms, its terminal, shown; a 10 ms one is not kept',
      [kept, said.map(d => d.idle.task)], [[['resize while out of view', 4254, name, true]], ['resize while out of view']]);
    check('and a task that asks to run again still does', runs, 3);
  }

  // rows: a hidden terminal draws no rows (perf r35). xterm's DOM renderer draws every row on each
  // selection change of a busy terminal, measuring each cell, which hidden reads 0 and forces a layout
  // each: hidden, its draws are only noted, a renderer set meanwhile too, and showing it draws once.
  // And a run of switches keeps at most 3 hidden terminals' renderers waiting for the quiet.
  async function rows() {
    showPane();
    openWorkspace('/ws/PROJ-5');
    await waitFor(() => tabs().length === 2);
    await settled();
    const of = name => TERMS.find(t => t.el && t.el.closest('.term-view') && t.el.closest('.term-view').dataset.name === name);
    const term = of('PROJ-5-1'), rs = term._core._renderService;
    $('#bTermTabs .term-tab[data-name="api-sh"]').click();
    await waitFor(() => !!$('#bTerm .term-view[data-name="api-sh"]:not(.hidden)'));
    const was = rs._renderer.value;
    const before = was.drawn;
    for (let i = 0; i < 5; i++) term.refresh(0, 23);
    rs.setRenderer(new DomRenderer());
    const next = rs._renderer.value;
    for (let i = 0; i < 5; i++) term.refresh(0, 23);
    const hiddenDrawn = [was.drawn - before, next.drawn];
    $('#bTermTabs .term-tab[data-name="PROJ-5-1"]').click();
    await waitFor(() => !!$('#bTerm .term-view[data-name="PROJ-5-1"]:not(.hidden)'));
    await settled();
    check('a hidden terminal\'s DOM renderer draws no rows, nor one set while it hides; shown again it draws them once',
      [hiddenDrawn, next.drawn], [[0, 0], 1]);
    // many switches in a row: the hidden terminals' renderers wait for the quiet, 3 at most
    await waitFor(() => WEBGL.live <= 1, 8000);
    const most = [];
    for (let i = 0; i < 8; i++) {
      $(`#bTermTabs .term-tab[data-name="${i % 2 ? 'PROJ-5-1' : 'api-sh'}"]`).click();
      openWorkspace(i % 2 ? '/ws/PROJ-5' : '/ws/PROJ-5');
      await sleep(250);
      most.push(CB.term.perf.counts().renderers);
    }
    check('a run of switches keeps at most 3 retired renderers beside the shown one', Math.max(...most) <= 4, true);
  }

  const write = () => { document.getElementById('out').textContent = JSON.stringify({ ...OUT, passed: `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}` }, null, 1); };
  try {
    for (const phase of [hidden, shown, covered, switched, reconnected, atlas, idle, paused, rows]) {
      OUT.phase = phase.name;
      await phase();
      write();
    }
    delete OUT.phase;
  } catch (err) { OUT.error = String(err && err.stack || err); }
  check('no terminal ever attached at no size', SOCKETS.filter(s => !(s.cols > 0 && s.rows > 0)), []);
  check('the page threw no error', ERRORS, []);
  write();
})();
