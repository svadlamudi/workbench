'use strict';
// statusbarcases.js: the browser test of the status bar as facts only and of Pull in the Changes head
// (the owner's option A), run in statusbar.html on changesstub.js's ACME-12, three commits behind
// origin/main, with api/store.go open on the branch me/ACME-12. Wide: Compare with is in no bar (the
// Changes head's menu picks the base); the bar holds the branch, the path, the caret, LF, UTF-8, the
// indent, Copy link, ⌘K and Help, no index count and no idle gopls; gopls shows starting, at work,
// failing and missing; a hairline between the cells shown, whatever is hidden between; Pull sits in the
// head after the branch and its base, "Pull 3" in neutral ink, opens its dialog, reads Pulling… with the
// spinner while its pull is in flight (the dialog closed too) and opens the dialog again, is gone up
// to date (Pull in latest main… staying in the slot head's ⋯), "Pull queued" while a pull waits; a
// narrow left slot keeps its icon and count; as the bar narrows it drops the indent, Copy link, the
// branch, then shortens the path to the file's name, and gives them back as it widens; the connection
// lost and Remote Control on, opened for real, each a cell of the bar's right. In the 412px and 380px
// frames: everything dropped but the file's name, the head's Pull its count alone beside the branch
// cut to "…" and its base whole, nothing cut off with the connection lost or Remote on. It writes
// {cases: [{label, ok, got, want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(30); } return true; }
  const q = s => document.querySelector(s);
  const qa = s => [...document.querySelectorAll(s)];
  const words = el => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
  // says is what a cell shows (a sentence or its short form, not both)
  const says = el => (el ? el.innerText.replace(/\s+/g, ' ').trim() : '');
  const shown = el => !!el && el.getClientRects().length > 0 && getComputedStyle(el).display !== 'none';
  const menu = () => qa('.cb-menu [role="menuitem"], .cb-menu .mi, #menu:not(.hidden) > div:not(.msep)').map(words).filter(Boolean);
  const closeMenus = () => { if (CB.menu.isOpen()) CB.menu.close(); hideMenu(); };
  const grey = c => { const m = String(c).match(/\d+(\.\d+)?/g); return !!m && m[0] === m[1] && m[1] === m[2]; };

  const bar = () => q('#statusbar'), pull = () => q('#tbPull');
  // cells are the bar's cells shown, left to right, by id (the branch by its own)
  const cells = () => qa('#statusbar #tbBranch, #statusbar #sbCrumbs, #statusbar .sb-right > *').filter(shown).map(e => e.id);
  const drops = () => bar().getAttribute('data-drop') || '';
  const spills = () => bar().scrollWidth > bar().clientWidth + 1;
  const crumbWords = () => qa('#sbCrumbs > span:not(.sep)').filter(shown).map(words);
  const lineLeft = id => getComputedStyle(q('#' + id)).borderLeftWidth;
  const pullState = () => [pull().classList.contains('hidden'), words(pull().querySelector('.cv-pull-label')), shown(pull().querySelector('.cv-pull-n')) ? words(pull().querySelector('.cv-pull-n')) : '', !!pull().querySelector('.ld-spin'), pull().getAttribute('aria-busy')];
  const dialog = () => q('.modal.pm-dialog');
  async function closeDialog() {
    const d = dialog();
    if (d) d.querySelector('.cancel').click();
    await until(() => !dialog(), 3000, 'the pull dialog closes');
  }

  // a stand-in for what the stubs under this page do not answer: Remote Control's status, the reach
  // probe while the connection is lost, and the dialog's fetch of origin main held while HELD is set
  const NET = { remote: null, offline: false, held: null, opened: 0 };
  const inner = window.fetch;
  const answer = body => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
  window.fetch = async (url, opts = {}) => {
    const u = new URL(String(url), location.href);
    if (u.pathname.endsWith('/api/remote-control') && NET.remote) return answer(NET.remote);
    if (u.pathname.endsWith(connutil.PROBE_PATH) && NET.offline) throw new TypeError('Failed to fetch');
    if (u.pathname.endsWith('/api/workspace/main-status') && u.searchParams.get('fetch') !== '0') {
      NET.opened++;
      if (NET.held) await NET.held.promise;
    }
    return inner(url, opts);
  };
  const hold = () => { let release; const promise = new Promise(r => { release = r; }); NET.held = { promise, release }; };
  const release = () => { const h = NET.held; NET.held = null; if (h) h.release(); };

  // the gopls cell for a status the server sends, and CB's failing and missing marks
  function gopls(status, { failing = null, missing = '' } = {}) {
    S.status = { ...(S.status || {}), index: 'ready', gopls: status };
    CB.goplsFailed = failing;
    CB.goplsMissing = missing;
    updateStatusBar();
    const g = q('#sbGopls');
    return [shown(g), says(g), g.className.replace('sb-gopls', '').trim()];
  }

  // the drops the bar takes at each width from w0 down to w1, in steps: the distinct ones in turn
  function dropsDown(w0, w1, step) {
    const seen = [];
    for (let w = w0; w >= w1; w -= step) {
      bar().style.width = w + 'px';
      fitStatusBar();
      const d = drops();
      if (seen[seen.length - 1] !== d) seen.push(d);
    }
    return seen;
  }

  async function wide() {
    const SPACE = ROUNDS.SPACE, file = SPACE + '/api/store.go';

    // ---- Compare with: in no bar, the Changes head's menu its one home
    check('Compare with leaves the status bar and shows nowhere: the Changes head\'s menu picks the base',
      [bar().contains(q('#tbBase')), q('#tbBase').getClientRects().length], [false, 0]);
    q('#viewChanges .tp-head .tp-key').click();
    await sleep(100);
    check('the Changes head\'s menu offers Compare with another branch…', menu().includes('Compare with another branch…'), true);
    closeMenus();

    // ---- the bar: facts only
    check('the bar holds facts only, in order: the branch, the path, the caret, LF, UTF-8, the indent and Copy link, then ⌘K and Help; no Compare, no Pull, no index count, no idle gopls',
      [cells(), q('#sbIndex'), /files indexed|gopls idle|Compare with|Pull/.test(words(bar()))],
      [['tbBranch', 'sbCrumbs', 'sbLink', 'sbPos', 'sbEol', 'sbEnc', 'sbIndent', 'sbSearch', 'sbHelp'], null, false]);
    check('a hairline before each cell shown after another, none before the first: ⌘K keeps its own with gopls hidden before it',
      ['sbLink', 'sbPos', 'sbIndent', 'sbSearch'].map(lineLeft), ['0px', '1px', '1px', '1px']);

    // ---- gopls: nothing to say idle or ready; starting, at work, failing and missing said
    const was = { status: S.status, failing: CB.goplsFailed, missing: CB.goplsMissing };
    check('gopls idle or ready says nothing; starting and at work pulse; an error, failing and missing are said',
      [gopls('stopped'), gopls('ready'), gopls('starting'), gopls('Loading packages'), gopls('error: no go.mod'), gopls('ready', { failing: { text: 'timeout' } }), gopls('stopped', { missing: 'Install gopls: go install golang.org/x/tools/gopls@latest' })],
      [[false, '', 'hidden'], [false, '', 'hidden'], [true, 'gopls: starting', 'busy'], [true, 'gopls: Loading packages', 'busy'], [true, 'error: no go.mod', 'err'], [true, 'gopls failing', 'warn'], [true, 'gopls missing', 'warn']]);
    check('a gopls cell said has its hairline, and ⌘K keeps its own after it', [gopls('starting') && lineLeft('sbGopls'), lineLeft('sbSearch')], ['1px', '1px']);
    {
      // short of room, a sentence says its short form, whole, the sentence in its tooltip; never cut with …
      gopls('Loading packages');
      const got = dropsDown(1400, 200, 10).pop(), g = q('#sbGopls');
      check('short of room at last, gopls says "gopls…" whole, its sentence in its tooltip; an error "gopls error"',
        [got, says(g), g.title, g.scrollWidth <= g.clientWidth + 0.5, (gopls('error: no go.mod'), fitStatusBar(), says(g)), g.title],
        ['indent link branch path facts caret short', 'gopls…', 'gopls: Loading packages', true, 'gopls error', 'error: no go.mod']);
      bar().style.width = '';
      fitStatusBar();
      check('wide again, the sentence is whole', [drops(), says(g)], ['', 'error: no go.mod']);
    }
    S.status = was.status;
    CB.goplsFailed = was.failing;
    CB.goplsMissing = was.missing;
    updateStatusBar();

    // ---- Pull in the head
    const hd = q('#viewChanges .tp-head');
    check('Pull sits in the Changes head after the branch and its base, out of the bar: "Pull 3"',
      [pull().parentElement === hd, pull().previousElementSibling === hd.querySelector('.tp-key'), bar().contains(pull()), pullState()],
      [true, true, false, [false, 'Pull', '3', false, null]]);
    const cs = el => getComputedStyle(el);
    check('its count is neutral, the label\'s own ink on no fill: no yellow badge',
      [cs(pull().querySelector('.cv-pull-n')).color === cs(pull().querySelector('.cv-pull-label')).color, cs(pull().querySelector('.cv-pull-n')).backgroundColor, grey(cs(pull()).color)], [true, 'rgba(0, 0, 0, 0)', true]);
    check('its name says what it is and how far behind', pull().getAttribute('aria-label'), 'Pull in latest main, 3 commits behind in 1 repo');
    pull().click();
    await until(() => !!dialog(), 5000, 'Pull opens Pull in latest main');
    check('Pull opens Pull in latest main', !!dialog(), true);
    await until(() => !pull().getAttribute('aria-busy'), 5000, 'the dialog\'s read ends');
    await closeDialog();

    // ---- Pulling…: the dialog's read held, the dialog closed; a press opens it again
    hold();
    const opened = NET.opened;
    pull().click();
    await until(() => !!dialog() && NET.opened > opened, 5000, 'the dialog reads origin main');
    check('while its pull is in flight Pull reads Pulling… with the standard spinner, no count, busy', pullState(), [false, 'Pulling…', '', true, 'true']);
    await closeDialog();
    check('closing the dialog leaves Pulling… in the head', pullState(), [false, 'Pulling…', '', true, 'true']);
    pull().click();
    await until(() => !!dialog(), 5000, 'Pulling… opens the dialog again');
    check('a press on Pulling… opens the dialog', !!dialog(), true);
    release();
    await until(() => !pull().getAttribute('aria-busy'), 5000, 'the pull read ends');
    check('the read in, Pull says its count again, no spinner', pullState(), [false, 'Pull', '3', false, null]);
    await closeDialog();

    // ---- up to date (W122, the owner: a button is never hidden for its state): Pull stays, off,
    // "Up to date" its words, the why in its tooltip and name; Pull in latest main… stays in the slot
    // head's ⋯ (it fetches again)
    CHG.behind = 0;
    CB.pullMain.open(SPACE);
    await until(() => pull().hasAttribute('data-fresh') && !pull().getAttribute('aria-busy'), 5000, 'Pull says it is up to date');
    await closeDialog();
    check('up to date, Pull stays in the head, off: "Up to date" its words, no count, the why in its tooltip and its name',
      [pullState()[0], shown(pull()), pull().disabled, says(pull()), shown(pull().querySelector('svg')), pull().title.split('\n')[0], pull().getAttribute('aria-label'), NARROWGUARD.cut(q('#viewChanges .tp-head'))],
      [false, true, true, 'Up to date', true, 'Up to date with origin/main', 'Pull in latest main: up to date with origin/main', []]);
    pull().click();
    await sleep(100);
    check('a press on Pull up to date opens nothing', !!dialog(), false);
    q('#lpHead [data-act="menu"]').click();
    await sleep(100);
    check('up to date, the slot head\'s ⋯ still has Pull in latest main…', menu().includes('Pull in latest main…'), true);
    closeMenus();

    // ---- queued: Pull stays to say so, up to date or not
    CHG.pull = { repos: [{ name: 'api', branch: 'me/ACME-12', behind: 0, offers: [{ strategy: 'rebase' }], default: 'rebase' }], queued: { queuedAt: new Date().toISOString(), repos: { api: { strategy: 'rebase' } } } };
    CB.pullMain.open(SPACE);
    await until(() => !pull().classList.contains('hidden') && !pull().getAttribute('aria-busy'), 5000, 'a queued pull shows Pull, its read in');
    await closeDialog();
    check('a pull waiting for the agent shows "Pull queued", no count', pullState(), [false, 'Pull queued', '', false, null]);
    CHG.pull = null;
    CHG.behind = 3;
    CB.pullMain.open(SPACE);
    await until(() => words(pull().querySelector('.cv-pull-n')) === '3' && !pull().classList.contains('queued') && !pull().getAttribute('aria-busy'), 8000, 'Pull 3 again');
    await closeDialog();

    // ---- a narrow left slot: the icon and the count
    const leftWas = want.left, leftAt = w => { want.left = w; layoutSizes('left'); };
    leftAt(260);
    await sleep(300);
    check('in a 260px left slot Pull is its icon and count, the branch cut keeping its key and its base whole',
      [shown(pull().querySelector('svg')), shown(pull().querySelector('.cv-pull-label')), words(pull().querySelector('.cv-pull-n')), words(q('#viewChanges .cvp-bn')).includes('ACME-12'), words(q('#viewChanges .cvp-base')), q('#viewChanges .cvp-base').scrollWidth <= q('#viewChanges .cvp-base').clientWidth],
      [true, false, '3', true, 'origin/main', true]);
    leftAt(leftWas);
    await sleep(300);

    // ---- the drop order as the bar narrows, and back
    check('as the bar narrows it drops the indent, then Copy link, then the branch, then shortens the path to the file\'s name; past that, LF and UTF-8, then the caret',
      dropsDown(1400, 200, 10), ['', 'indent', 'indent link', 'indent link branch', 'indent link branch path', 'indent link branch path facts', 'indent link branch path facts caret']);
    bar().style.width = '';
    dropsDown(1400, 360, 10);
    check('short of room for the file\'s name the path is its icon and name alone; the caret and the file\'s facts stay',
      [crumbWords(), shown(q('#sbCrumbs .ic')), ['sbPos', 'sbEol', 'sbEnc'].map(id => shown(q('#' + id))), ['sbIndent', 'sbLink', 'tbBranch'].map(id => shown(q('#' + id)))], [['store.go'], true, [true, true, true], [false, false, false]]);
    bar().style.width = '';
    fitStatusBar();
    check('wide again, it gives them all back', [drops(), cells().length], ['', 9]);
    // a resize alone (the window's, a splitter's) refits it, nothing else asked
    bar().style.width = '600px';
    await until(() => drops() !== '', 3000, 'the bar refits as it narrows');
    const narrowed = drops();
    bar().style.width = '';
    await until(() => drops() === '', 3000, 'the bar refits as it widens');
    check('a resize alone refits the bar: narrowed it drops, widened it gives all back', [narrowed !== '', drops(), cells().length], [true, '', 9]);
    {
      let w = 1400;
      for (; w > 200 && !drops().split(' ').includes('link'); w -= 10) { bar().style.width = w + 'px'; fitStatusBar(); }
      const first = qa('#statusbar .sb-right > *').find(shown);
      check('a dropped cell takes its hairline with it: with Copy link dropped the caret leads, with none', [drops(), first.id, lineLeft(first.id)], ['indent link', 'sbPos', '0px']);
      bar().style.width = '';
      fitStatusBar();
    }

    await forced();

    // ---- the connection lost and Remote Control on, opened for real
    NET.offline = true;
    await CB.reach.probe(true);
    await CB.reach.probe(true);
    await until(() => shown(q('#sbConn')), 5000, 'the bar says the connection is lost');
    check('the connection lost: its cell leads the bar\'s right, its sentence whole, the bar does not spill, ⌘K and Help whole',
      [qa('#statusbar .sb-right > *').find(shown).id, says(q('#sbConn')), spills(), NARROWGUARD.cut(bar())], ['sbConn', connutil.line({ down: true }) + ' Try again', false, []]);
    NET.remote = { enabled: true, running: true, sessions: 1, dir: '/home/me/ws' };
    document.dispatchEvent(new Event('visibilitychange'));
    await until(() => shown(q('#sbRemote')), 5000, 'Remote Control shows');
    check('Remote Control on: "Remote · 1" before ⌘K with its hairline; the bar does not spill',
      [words(q('#sbRemote')), cells().slice(-3), lineLeft('sbRemote'), spills(), NARROWGUARD.cut(bar())], ['Remote · 1', ['sbRemote', 'sbSearch', 'sbHelp'], '1px', false, []]);
    check('with both, the bar narrowing still drops in its order, the connection saying "Offline" last', [dropsDown(1400, 300, 10), says(q('#sbConn'))],
      [['', 'indent', 'indent link', 'indent link branch', 'indent link branch path', 'indent link branch path facts', 'indent link branch path facts caret', 'indent link branch path facts caret short'], 'Offline Try again']);
    bar().style.width = '';
    fitStatusBar();
    NET.offline = false;
    await CB.reach.probe(true);
    NET.remote = null;
    document.dispatchEvent(new Event('visibilitychange'));
    await until(() => !shown(q('#sbConn')) && !shown(q('#sbRemote')), 5000, 'the connection back and Remote off');
  }

  // forced (W120): cut by a fraction of a pixel, which scrollWidth and clientWidth, whole pixels, read
  // whole (wbutil.overflows). A crumb 0.4px short of its words is a cut crumb: the bar drops in its
  // order until it is gone (the path its file's name alone). The bar's cells, none able to shrink, 0.4px
  // past its room: the bar drops its first, the indent. Each read whole first, else the case is vacuous
  async function forced() {
    const settle = () => { fitStatusBar(); return drops(); };
    bar().style.width = '';
    check('forced: the bar wide, nothing dropped, every crumb whole', [settle(), qa('#sbCrumbs > span:not(.sep)').filter(shown).some(wbutil.overflows)], ['', false]);
    const crumb = qa('#sbCrumbs > span:not(.sep)').filter(shown)[0], range = document.createRange();
    range.selectNodeContents(crumb);
    { const b = crumb.getBoundingClientRect(), cs = getComputedStyle(crumb), f = k => parseFloat(cs[k]) || 0, edges = f('paddingLeft') + f('paddingRight') + f('borderLeftWidth') + f('borderRightWidth');
      const need = range.getBoundingClientRect().right - (b.left + f('borderLeftWidth') + f('paddingLeft'));
      crumb.style.maxWidth = `${(need - 0.4 + (cs.boxSizing === 'border-box' ? edges : 0)).toFixed(2)}px`; }
    check(`forced: a crumb ("${words(crumb)}") 0.4px short of its words, a cut crumb: the bar drops until it is gone, the path its file's name`,
      [settle(), crumbWords(), crumb.scrollWidth > crumb.clientWidth + 1], ['indent link branch path', ['store.go'], false]);
    crumb.style.maxWidth = '';
    check('forced: the crumb with its room back: nothing dropped', settle(), '');
    const pin = document.createElement('style');
    // nothing in the bar shrinks: the 0.4px is the row's alone, no crumb or name squeezed to take it
    pin.textContent = '#statusbar, #statusbar * { flex-shrink: 0 !important; }';
    document.head.append(pin);
    bar().style.width = 'max-content';
    settle();
    const st = getComputedStyle(bar()), b = bar().getBoundingClientRect();
    const full = st.boxSizing === 'border-box' ? b.width : b.width - ['paddingLeft', 'paddingRight', 'borderLeftWidth', 'borderRightWidth'].reduce((n, k) => n + parseFloat(st[k]), 0);
    check('forced: the bar as wide as its cells, none able to shrink: nothing dropped', [drops(), wbutil.overflows(bar())], ['', false]);
    bar().style.width = `${(full - 0.4).toFixed(2)}px`;
    check('forced: the same cells 0.4px past the bar\'s room: the bar drops the indent, where scrollWidth reads it whole',
      [settle(), wbutil.overflows(bar()), bar().scrollWidth > bar().clientWidth + 1], ['indent', false, false]);
    pin.remove();
    bar().style.width = '';
    check('forced: the bar wide again: nothing dropped', settle(), '');
  }

  // the 412px and 380px frames
  async function narrow() {
    await until(() => drops() === 'indent link branch path', 5000, 'the bar has dropped what it needs');
    check('narrow, the bar has dropped the indent, Copy link and the branch, its path the file\'s name alone, the caret and the file\'s facts kept; nothing cut off',
      [drops(), crumbWords(), ['sbPos', 'sbEol', 'sbEnc'].map(id => shown(q('#' + id))), spills(), NARROWGUARD.cut(bar())], ['indent link branch path', ['store.go'], [true, true, true], false, []]);
    // W122c: o-chrome's find: the branch drawn "…/…" past its 12px box, its least cut wider than its room.
    // G-34: beside Pull's 24px at the least, the 160px sidebar has no room for the branch's icon either:
    // it is named by the branch, not drawn (data-bn none; it was "icon" beside a 16px Pull)
    // w134f: in a narrow window the sidebar is a drawer over the editor: opened at the slot's minimum
    // (160px, as a user drags it), its Changes head fits beside Pull as the 160px sidebar did
    CB.rp.slots.setSizes({ ...CB.rp.slots.sizes(), left: 160 });
    CB.panes.show('changes', 'api');
    await until(() => q('#app').classList.contains('drawer-open') && Math.round(q('#sidebar').getBoundingClientRect().width) === 160, 5000, 'the Changes drawer open at 160px');
    // the head fits as its width is told (changes.js's observer): an observer made after it is told
    // after it, in the same frame
    await new Promise(resolve => { const ro = new ResizeObserver(() => { ro.disconnect(); setTimeout(resolve); }); ro.observe(q('#viewChanges .cvp-top')); });
    const bi = q('#viewChanges .cvp-bi');
    check('narrow, with no room for the branch\'s first word nor its icon beside Pull the head names the branch by its icon, not drawn, its base whole, nothing past its box, with Pull its count alone',
      [shown(q('#viewChanges .cvp-bn')), q('#viewChanges .cvp-top').dataset.bn, shown(bi), bi.getAttribute('role'), bi.getAttribute('aria-label'), q('#viewChanges .tp-key').title.startsWith('me/ACME-12, '),
        words(q('#viewChanges .cvp-base')), wbutil.overflows(q('#viewChanges .cvp-bn')), wbutil.overflows(q('#viewChanges .cvp-key')), wbutil.overflows(q('#viewChanges .tp-key')),
        pull().hasAttribute('data-tight'), shown(pull().querySelector('svg')), shown(pull().querySelector('.cv-pull-label')), words(pull().querySelector('.cv-pull-n')), NARROWGUARD.cut(q('#viewChanges .tp-head'))],
      [false, 'none', true, 'img', 'me/ACME-12', true, 'origin/main', false, false, false, true, false, false, '3', []]);
    { // G-34: Pull as its count alone ("3") is 24px wide at the least: 11.5px either side of its middle is its own
      const p = pull(), r = p.getBoundingClientRect(), x = (r.left + r.right) / 2, y = (r.top + r.bottom) / 2, mine = (a, b) => { const el = document.elementFromPoint(a, b); return !!el && (el === p || p.contains(el)); };
      check('G-34: narrow, Pull as its count alone ("3") is 24px wide at the least, its clicks 11.5px left, right, above and below its middle',
        [r.width >= 24, mine(x - 11.5, y), mine(x + 11.5, y), mine(x, y - 11.5), mine(x, y + 11.5)], [true, true, true, true, true]);
    }
    { // W122c2: a base longer than origin/main: past the key at 160 on the base round
      const refresh = b => { CHG.all.base = b; for (const r of CHG.all.repos) r.base = b; q('#lpHead [data-act="menu"]').click(); qa('#menu:not(.hidden) > div, .cb-menu [role="menuitem"]').find(m => words(m) === 'Refresh').click(); closeMenus(); };
      const base = () => q('#viewChanges .cvp-base'), LONG = 'origin/release/2026-12-hotfix';
      refresh(LONG);
      await until(() => (base().dataset.whole || base().textContent) === LONG, 5000, 'the head compares with the long base');
      await sleep(100);
      check('narrow, a base longer than origin/main is cut by whole words keeping its last part once the branch is gone, the head\'s button named whole, nothing past its box',
        [q('#viewChanges .cvp-top').dataset.bn, q('#viewChanges .cvp-top').dataset.base, /^(origin\/…|…)\/2026(-12(-hotfix)?)?…?$/.test(base().textContent) && base().textContent !== LONG, q('#viewChanges .tp-key').getAttribute('aria-label'),
          wbutil.overflows(q('#viewChanges .cvp-key')), wbutil.overflows(q('#viewChanges .tp-key')), NARROWGUARD.cut(q('#viewChanges .tp-head'))],
        ['none', 'cut', true, `me/ACME-12 vs ${LONG}`, false, false, []]);
      refresh('origin/main');
      await until(() => base().textContent === 'origin/main' && !q('#viewChanges .cvp-top').dataset.base, 5000, 'the head compares with origin/main again');
    }
    NET.offline = true;
    await CB.reach.probe(true);
    await CB.reach.probe(true);
    await until(() => shown(q('#sbConn')), 5000, 'the bar says the connection is lost');
    NET.remote = { enabled: true, running: true, sessions: 1, dir: '/home/me/ws' };
    document.dispatchEvent(new Event('visibilitychange'));
    await until(() => shown(q('#sbRemote')), 5000, 'Remote Control shows');
    await until(() => drops().endsWith('short'), 5000, 'the bar gives up the file\'s facts and the caret, then says the short form');
    const said = q('#sbConn > span');
    check('narrow, with the connection lost and Remote on, the bar gives up the file\'s facts and the caret, then the connection says "Offline · Try again" whole (its sentence in its tooltip), nothing cut with …, and nothing is cut off: Try again, Remote, ⌘K and Help whole',
      [drops(), says(q('#sbConn')), said.scrollWidth <= said.clientWidth + 0.5, said.title, spills(), NARROWGUARD.cut(bar())],
      ['indent link branch path facts caret short', 'Offline Try again', true, connutil.line({ down: true }), false, []]);
    // up to date (W122): Pull stays, off, folded to its ↓ in the tight head, the why in its tooltip and name
    CHG.behind = 0;
    CB.pullMain.open(ROUNDS.SPACE);
    await until(() => pull().hasAttribute('data-fresh') && !pull().getAttribute('aria-busy'), 5000, 'Pull says it is up to date');
    await closeDialog();
    await until(() => pull().hasAttribute('data-tight'), 3000, 'the head fits Pull up to date');
    check('narrow, up to date: Pull stays, off, its ↓ alone (its words in its tooltip and name), nothing in the head cut',
      [shown(pull()), pull().disabled, shown(pull().querySelector('svg')), shown(pull().querySelector('.cv-pull-label')), pull().title.split('\n')[0], pull().getAttribute('aria-label'), NARROWGUARD.cut(q('#viewChanges .tp-head'))],
      [true, true, true, false, 'Up to date with origin/main', 'Pull in latest main: up to date with origin/main', []]);
  }

  addEventListener('DOMContentLoaded', async () => {
    try {
      const SPACE = ROUNDS.SPACE, path = SPACE + '/api/store.go';
      await until(() => READY && S.pid === 'acme-12' && !!q('#viewChanges .cvp-file') && words(pull().querySelector('.cv-pull-n')) === '3');
      await openFile(path);
      await until(() => !!q('#sbCrumbs .ic'));
      CB.files.peek(path).branch = 'me/ACME-12';
      updateStatusBar();
      await until(() => !q('#tbBranch').classList.contains('hidden'), 5000, 'the branch is set');
      if (window.NARROW) await narrow(); else await wide();
      check('w133c: every titled element shown at the end shows its tooltip in the app popover', await tipSweep(document), []);
      check('the page threw no error', window.ERRORS || [], []);
    } catch (err) { OUT.error = String((err && err.stack) || err); } finally {
      OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
      document.getElementById('out').textContent = JSON.stringify(OUT, null, 1);
    }
  });
})();
