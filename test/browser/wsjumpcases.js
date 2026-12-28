'use strict';
// wsjumpcases.js: the browser test of ⌘J (wsjump.js, jumppreview.js) on wsjump.html (overviewstub.js,
// navstub.js and wsjumpstub.js: four workspaces, the rail folded): Mod+J opens it from the page, an
// editor and a terminal, neither seeing the key; the count over the whole inventory, hidden ones
// under Hidden; the words narrowing and marking the rows; each row's state chip; the preview with
// its changed files and PRs; "Also found" from GET /api/findinfiles; ↑↓ and ⏎; → stepping into the
// preview and ⏎ landing on that file or PR; Esc stepping out, clearing, then closing; ⌥⏎ running the
// target's primary without switching; ⌘⏎ opening it beside; the toggle to the grid and back, its
// columns, arrows and filter; nothing overflowing at 1280 wide; the view kept over a reload; the
// ws.switcher setting turning it off. It writes {cases: [{label, ok, got, want}], error} into #out.
(() => {
  const KEPT = sessionStorage.getItem('wsjump.cases');
  const OUT = { cases: KEPT ? JSON.parse(KEPT) : [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  // views draw once a frame (CB.draws, perf r33) and headless draws no frame: each look comes after
  // the frame's drawing, as in the browser
  const frame = () => { if (window.CB && CB.draws) CB.draws.flush(); };
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while ((frame(), !fn())) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(50); } frame(); return true; }
  const $1 = s => document.querySelector(s);
  const $all = s => [...document.querySelectorAll(s)];
  const name = p => p.split('/').pop();
  const MOD = /Mac/.test(navigator.platform) ? { metaKey: true } : { ctrlKey: true };
  const down = (target, key, code, extra = {}) => target.dispatchEvent(new KeyboardEvent('keydown', { key, code, bubbles: true, cancelable: true, ...extra }));
  const modJ = target => down(target, 'j', 'KeyJ', MOD);
  const dialog = () => $1('.modal.wsj');
  const q = () => $1('.modal.wsj .wsj-q');
  const type = text => { q().value = text; q().dispatchEvent(new Event('input')); };
  const rows = () => $all('.wsj-row').map(r => name(r.dataset.path));
  const sel = () => name(CB.wsJump.selected());

  const text = s => { const n = $1(s); return n ? n.textContent : ''; };
  const view = () => dialog().dataset.view;
  const foot = () => $all('.wsj-foot .wsj-fk').map(k => k.textContent);
  const visible = el => !!el && getComputedStyle(el).display !== 'none' && el.getClientRects().length > 0;
  const chipWord = path => $all('.wsj-row').find(r => r.dataset.path === path).querySelector('.sc .cw').textContent;
  const entryNames = () => $all('.wsj-prev [data-jp-i]').map(e => e.querySelector('.jp-nm').textContent);
  const picked = () => { const e = $1('.wsj-prev [data-jp-i][aria-selected="true"]'); return e ? e.querySelector('.jp-nm').textContent : ''; };
  // fits lists what does not fit: the sheet in a 1280 by 800 window, and any part of it wider than its box
  function fits() {
    const r = dialog().getBoundingClientRect(), bad = [];
    if (r.left < 0 || r.right > 1280 || r.top < 0 || r.bottom > 800) bad.push(`sheet ${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.width)}x${Math.round(r.height)}`);
    for (const el of $all('.modal.wsj, .wsj-in, .wsj-main, .wsj-list, .wsj-prev, .wsj-grid, .wsj-col, .wsj-cap, .wsj-foot, .wsj-row, .jp, .jp-cols').filter(visible)) {
      const b = el.getBoundingClientRect();
      if (el.scrollWidth > el.clientWidth + 1 || b.right > r.right + 1 || b.left < r.left - 1) bad.push(el.className);
    }
    return bad;
  }
  function done() {
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    $1('#out').textContent = JSON.stringify(OUT);
  }

  // motionCases: ⌘J fades in and settles; on Esc it is gone at once and a still copy fades out where
  // it was (motion.js enter and dismiss), reduced motion off for this one look
  async function motionCases() {
    CB.motion.reduced(false);
    try {
      CB.wsJump.open('');
      const box = dialog(), back = $1('.wsj-back'), look = el => el.getAnimations().map(a => { const k = a.effect.getKeyframes()[0]; return [a.effect.getTiming().duration, String(k.opacity), k.translate]; });
      check('⌘J fades in and settles 6px over --motion-fast, its scrim fading in with it', [look(box), look(back)], [[[120, '0', '0px -6px']], [[120, '0', '0px']]]);
      for (const a of document.getAnimations()) a.finish();
      await sleep(30);
      down(q(), 'Escape', 'Escape');
      const c = $1('.mo-copy.wsj');
      check('Esc: ⌘J is gone at once, a still copy of it and its scrim fading out over --motion-fast where it was',
        [!!dialog(), !!$1('.modal, .modal-back:not(.hidden)'), !!c, !!c && c.inert, !!c && c.getAnimations().map(a => a.effect.getTiming().duration), $all('.mo-copy').length], [false, false, true, true, [120], 2]);
      for (const a of document.getAnimations()) a.finish();
      await sleep(30);
      check('then the copies go', $all('.mo-copy').length, 0);
    } finally { CB.motion.reduced(null); }
  }

  // noneCases: ⌘J with no workspace at all says so and offers the New menu's rows, Enter starting one
  async function noneCases() {
    const inv = CB.inventory, realAll = inv.all, realAsks = inv.asks, realView = CB.prefs.get('jump.view', 'list');
    inv.all = () => [];
    inv.asks = () => [];
    try {
      CB.prefs.set('jump.view', 'list');
      CB.wsJump.open('');
      await until(() => !!$1('.wsj .wsj-nonehead'));
      const newRows = $all('.wsj-list .wsj-new');
      check('no workspaces: ⌘J says so and lists the New menu\'s rows, the first one on; no preview and no count',
        [$1('.wsj .wsj-nonehead').textContent, newRows.map(r => r.querySelector('.wsj-key').textContent), $1('.wsj-list .wsj-row[aria-selected="true"]').querySelector('.wsj-key').textContent, $1('.wsj-prev').textContent.trim(), $1('.wsj-n').textContent, newRows.every(r => r.getBoundingClientRect().height >= 24), newRows.filter(r => { const k = r.querySelector('.wsj-key'); return k.scrollWidth > k.clientWidth; }).length],
        ['No workspaces yet', ['New ticket workspace…', 'Without a ticket…', 'Scratch space…', 'Ask about the code', 'Review PRs…', 'Bring in a running session', 'Open workspace', 'Add project folder…'], 'New ticket workspace…', '', '', true, 0]);
      const off = newRows.filter(r => r.getAttribute('aria-disabled') === 'true');
      check('an off row is dimmed and says why as its sub text', off.map(r => [r.querySelector('.wsj-key').textContent, /^off: /.test(r.querySelector('.wsj-title').textContent), getComputedStyle(r).opacity]),
        off.map(r => [r.querySelector('.wsj-key').textContent, true, '0.55']));
      q().value = 'zzz';
      q().dispatchEvent(new Event('input', { bubbles: true }));
      check('typing does not filter them away', [$1('.wsj .wsj-nonehead').textContent, $all('.wsj-list .wsj-new').length], ['No workspaces yet', newRows.length]);
      down(q(), 'Enter', 'Enter');
      await until(() => !!$1('.modal h2') && /New ticket workspace/.test($1('.modal h2').textContent));
      check('Enter starts the row picked: the New ticket workspace dialog, ⌘J closed', [($1('.modal h2') || {}).textContent, !!dialog()], ['New ticket workspace', false]);
      document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
      await until(() => !$1('.modal h2'));
    } finally {
      inv.all = realAll;
      inv.asks = realAsks;
      CB.prefs.set('jump.view', realView);
    }
  }

  // listToPreview: → steps into the preview's files and PRs, ⏎ lands on the exact one
  async function listToPreview() {
    const { P } = OV;
    const opened = [], panes = [];
    const realOpen = CB.groups.open, realShow = CB.panes.show;
    CB.groups.open = (path, opts) => { opened.push([name(path), opts.kind]); return Promise.resolve(null); };
    CB.panes.show = (...a) => { panes.push(a[0]); return realShow.apply(CB.panes, a); };
    try {
      await CB.inventory.activate(P.a12);
      await until(() => S.pid === 'acme-12' && !!S.changes);
      CB.wsJump.open('signing');
      await until(() => sel() === 'ACME-14' && entryNames().length === 2);
      check('another workspace\'s changed files are read once it is picked (GET /api/changes), deleted ones too', [entryNames(), $1('.wsj-prev .jp-col .jp-lbl').textContent, CHANGES_READ.filter(p => p === 'acme-14').length], [['keys/rotate.go', 'keys/old.go'], 'Changed files · 2', 1]);
      check('the preview\'s file and PR rows are 24px targets (lens)', [$all('.wsj-prev .jp-f[data-jp-i]').length > 0, $all('.wsj-prev .jp-f[data-jp-i]').every(e => e.getBoundingClientRect().height >= 24)], [true, true]);
      { const it = CB.inventory.get(P.a14), ask = (it.asks || []).find(a => a.source !== 'step' && a.kind !== 'primary'), was = ask && ask.title;
        const LONG = `Pass 5 found two ways. ${'The exporter writes each invoice twice when a retry fires during a slow upload, and the totals are computed too early. '.repeat(5)}Which of the two do you want?`;
        if (ask) { ask.title = LONG; type('signing '); type('signing'); await until(() => !!$1('.wsj-prev .jp-next') && $1('.wsj-prev .jp-next').textContent.includes('too early')); }
        const nx = $1('.wsj-prev .jp-next');
        check('a paragraph-long ask shows whole in the preview, its last words too, not cut at six lines', [!!ask, LONG.length > 600, !!nx && nx.textContent.includes('Which of the two do you want?'), !!nx && nx.scrollHeight <= nx.clientHeight + 1], [true, true, true, true]);
        if (ask) { ask.title = was; type('signing '); type('signing'); await until(() => sel() === 'ACME-14' && entryNames().length === 2); } }
      down(q(), 'ArrowRight', 'ArrowRight');
      check('the footer keys that are buttons take clicks over 24px (L-17)', [(els => els.map(e => { const r = e.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2; return [[0, -11], [0, 11], [-11, 0], [11, 0]].every(([dx, dy]) => { const at = document.elementFromPoint(x + dx, y + dy); return !!at && (at === e || e.contains(at)); }); }))($all('.wsj-foot button.wsj-fk:not(:disabled)')).every(Boolean), $all('.wsj-foot button.wsj-fk:not(:disabled)').length > 0], [true, true]);
      check('→ steps into the preview: its first item picked, the list dimmed, the footer saying what ⏎ opens', [CB.wsJump.drilled(), picked(), $1('.wsj-main').hasAttribute('data-drill'), foot()],
        [0, 'keys/rotate.go', true, ['↑↓items', '↵Open rotate.go', '←back to the list', 'Escback']]);
      down(q(), 'ArrowDown', 'ArrowDown');
      down(q(), 'ArrowDown', 'ArrowDown');
      check('↓ moves inside the preview and stops at its end, the row selection staying', [picked(), sel()], ['keys/old.go', 'ACME-14']);
      down(q(), 'ArrowLeft', 'ArrowLeft');
      check('← steps back to the list', [CB.wsJump.drilled(), picked(), !!dialog()], [-1, '', true]);
      down(q(), 'ArrowRight', 'ArrowRight');
      down(q(), 'Escape', 'Escape');
      check('Esc steps out of the preview first, the words kept', [CB.wsJump.drilled(), q().value, !!dialog()], [-1, 'signing', true]);
      down(q(), 'ArrowRight', 'ArrowRight');
      down(q(), 'Enter', 'Enter');
      await until(() => opened.length > 0);
      check('⏎ on a file opens its workspace on that file\'s diff', [S.pid, CB.ws.current(), opened, !!dialog()], ['acme-14', P.a14, [['rotate.go', 'review']], false]);

      CB.wsJump.open('export');
      await until(() => sel() === 'ACME-12' && entryNames().length === 3);
      down(q(), 'ArrowRight', 'ArrowRight');
      down(q(), 'ArrowDown', 'ArrowDown');
      down(q(), 'ArrowDown', 'ArrowDown');
      check('the PRs follow the files in the preview', [picked(), foot()[1]], ['api#251 open', '↵Open api#251 in PRs']);
      down(q(), 'Enter', 'Enter');
      await until(() => panes.includes('prs'));
      check('⏎ on a PR opens its workspace on the PRs pane', [S.pid, panes.includes('prs'), opened.length, !!dialog()], ['acme-12', true, 1, false]);

      CB.wsJump.open('export');
      await until(() => sel() === 'ACME-12' && entryNames().length === 3);
      $all('.wsj-prev [data-jp-i]')[1].click();
      await until(() => opened.length > 1);
      check('a click on a file of the preview lands on it too', opened[1], ['retry.go', 'review']);

      CB.wsJump.open('exp');
      q().setSelectionRange(1, 1);
      down(q(), 'ArrowRight', 'ArrowRight');
      check('→ inside the words moves the caret, not into the preview', CB.wsJump.drilled(), -1);
      CB.wsJump.close();
    } finally {
      CB.groups.open = realOpen;
      CB.panes.show = realShow;
    }
  }

  const colsOf = () => $all('.wsj-col').map(c => [c.querySelector('.wsj-ch b').textContent, [...c.querySelectorAll('.wsj-row')].map(r => name(r.dataset.path))]);
  const colOfSel = () => { const c = $1('.wsj-col[data-cur]'); return c ? c.dataset.col : ''; };

  // gridCases: the toggle to the grid and back, its columns, arrows, filter and ⏎
  async function gridCases() {
    const { P } = OV;
    await CB.inventory.activate(P.a12);
    await until(() => S.pid === 'acme-12');
    CB.wsJump.open();
    $1('[data-wsj-view="grid"]').click();
    const want = J => J.columns(CB.inventory.all(), '').cols.map(c => [c.name, c.items.map(i => name(i.path))]);
    const boxOf = () => { const r = dialog().getBoundingClientRect(), i = q().getBoundingClientRect(), t = $1('.wsj-views').getBoundingClientRect(); return [r.left, r.width, r.height, i.left, i.width, t.left].map(Math.round); };
    $1('[data-wsj-view="list"]').click();
    const listBox = boxOf();
    $1('[data-wsj-view="grid"]').click();
    check('the sheet is one size in both views: the input and the toggle do not move', boxOf(), listBox);
    check('the columns are named by state as everywhere; Stopped only while a workspace is stopped', colsOf().map(c => c[0]),
      steputil.BUCKETS.map(b => b[0]).filter(id => id !== 'waiting' && (id !== 'stopped' || CB.inventory.buckets().stopped.length)).map(id => ({ you: 'Needs you', stopped: 'Stopped', working: 'Working', idle: 'Idle', parked: steputil.REST_WORDS })[id]));
    check('Needs you holds exactly the workspaces every other surface counts', [colsOf()[0][1].slice().sort(), CB.inventory.workspacesWithAsks().map(name).sort()], [CB.inventory.buckets().you.map(i => name(i.path)).sort(), CB.inventory.buckets().you.map(i => name(i.path)).sort()]);
    check('a grid card says its key whole: the chip sits on the second line with the title', $all('.wsj-tile').filter(t => !t.classList.contains('wsj-ask')).map(t => [!!t.querySelector('.wsj-l1 .wsj-chip'), !!t.querySelector('.wsj-l2 .wsj-chip'), t.querySelector('.wsj-key').scrollWidth > t.querySelector('.wsj-key').clientWidth + 1 && t.querySelector('.wsj-key').textContent.length < 12]).filter(x => x[0] || !x[1] || x[2]), []);
    check('the toggle switches to the grid: a column per state, every workspace in one, the pick kept as a pref',
      [view(), colsOf().map(c => c[0]), colsOf(), rows().length, CB.prefs.get('jump.view'), localStorage.getItem('cb.jump.view'), visible($1('.wsj-prev')), document.activeElement === q()],
      ['grid', ['Needs you', 'Working', 'Idle', 'Parked & quiet'], want(wsjumputil), 4, 'grid', '"grid"', false, true]);
    check('a strip under the grid says the selected one\'s lane and chip', [sel(), $1('.wsj-cap .jp-key').textContent, !!$1('.wsj-cap .sc')], ['ACME-12', 'ACME-12', true]);
    check('the grid fits a 1280 by 800 window too', fits(), []);
    const cols = () => wsjumputil.columns(CB.inventory.all(), q().value).cols;
    const from = CB.wsJump.selected();
    down(q(), 'ArrowRight', 'ArrowRight');
    check('→ goes to the next column that has any', CB.wsJump.selected(), wsjumputil.gridMove(cols(), from, 'right'));
    down(q(), 'ArrowLeft', 'ArrowLeft');
    check('← comes back', CB.wsJump.selected(), from);
    down(q(), 'ArrowDown', 'ArrowDown');
    check('↓ moves inside the column', CB.wsJump.selected(), wsjumputil.gridMove(cols(), from, 'down'));
    const before = colOfSel();
    down(q(), 'Tab', 'Tab');
    check('⇥ goes to the next column, the words keeping the keyboard', [colOfSel() !== before, document.activeElement === q()], [true, true]);

    type('tidy');
    check('the words narrow every column, the matches marked, the empty ones saying so', [rows(), $1('.wsj-tile mark').textContent.toLowerCase(), $all('.wsj-cnone').map(n => n.textContent), $1('.wsj-n').textContent],
      [['nt-tidy-docs'], 'tidy', ['no match', 'no match', 'no match'], '1 of 4 workspaces match']);
    down(q(), 'Enter', 'Enter');
    await until(() => S.pid === 'nt-tidy-docs');
    check('⏎ in the grid opens the selected workspace', [CB.ws.current(), !!dialog()], [P.nt, false]);

    modJ(document.body);
    check('⌘J opens in the view it was left in', view(), 'grid');
    down(q(), 'g', 'KeyG', MOD);
    check('⌘G switches back to the list with its preview', [view(), CB.prefs.get('jump.view'), visible($1('.wsj-prev')), visible($1('.wsj-grid'))], ['list', 'list', true, false]);
    down(q(), 'g', 'KeyG', MOD);
    check('and to the grid again', [view(), localStorage.getItem('cb.jump.view')], ['grid', '"grid"']);
    down(q(), 'Escape', 'Escape');
    check('Esc closes the grid', !!dialog(), false);
  }

  // afterReload: the view picked before the page was loaded again is the one ⌘J opens in
  async function afterReload() {
    sessionStorage.removeItem('wsjump.cases');
    sessionStorage.removeItem('wsjump.view');
    modJ(document.body);
    await until(() => !!dialog());
    check('the view survives a reload: ⌘J opens as the grid', [view(), CB.prefs.get('jump.view'), $all('.wsj-col').length], ['grid', 'grid', 4]);
    CB.wsJump.setView('list');
    check('and the list is one toggle away', [view(), visible($1('.wsj-prev'))], ['list', true]);
    CB.wsJump.close();
    if (ERRORS.length) OUT.error = ERRORS.join('\n');
  }

  // fakeTarget is an element standing for an editor's or a terminal's input, which records the keys
  // that reach it.
  function fakeTarget(cls, inner) {
    const box = document.createElement('div');
    box.className = cls;
    box.innerHTML = `<textarea class="${inner}"></textarea>`;
    document.body.appendChild(box);
    const ta = box.querySelector('textarea');
    ta.seen = [];
    ta.addEventListener('keydown', e => ta.seen.push(e.key));
    return ta;
  }

  addEventListener('DOMContentLoaded', async () => {
    try {
      const { P } = OV;
      await until(() => READY && CB.ws.dashData() && S.pid === 'acme-12' && CB.inventory.all().length >= 4);
      if (KEPT) { await afterReload(); return done(); }

      modJ(document.body);
      await until(() => !!dialog());
      check('Mod+J opens ⌘J from the page, the input focused, the hint and the count over every workspace', [!!dialog(), document.activeElement === q(), foot().filter(k => !k.startsWith('⌥')), $1('.wsj-n').textContent, view()],
        [true, true, ['↑↓move', '↵Open', '⌘↵Open beside', '→into the preview', '⌘Ggrid', 'Escclose'], '4 workspaces', 'list']); // ⌘↵ in its place, off on the workspace on screen (w127b)
      check('the rows come in their sections, the current one selected and previewed', [rows().length, sel(), $1('.wsj-prev .jp-key').textContent], [4, 'ACME-12', 'ACME-12']);
      { const crewChip = CB.crew.chip;
        CB.crew.chip = () => ({ state: 'turn', tone: 'you', icon: 'dot', word: 'Question', detail: 'Retry 503 as well?', bare: true, tip: 'Question: Retry 503 as well?' });
        const row = document.createElement('span');
        row.className = 'wsj-chip';
        row.innerHTML = CB.jumpPreview.rowChip({ path: P.a12 });
        $1('.wsj-list').append(row);
        const cw = row.querySelector('.cw');
        check('a row whose ask is a question that reads as one still says its word, not a bare dot (r15fable-1)', [cw && cw.textContent, cw && cw.offsetWidth > 0], ['Question', true]);
        row.remove();
        CB.crew.chip = crewChip; }
      check('every row carries its workspace\'s state chip, drawn bare', [$all('.wsj-list .wsj-row .wsj-chip .sc').length, $all('.wsj-list .wsj-row .sc .cseg').filter(visible).length, chipWord(P.a12) === CB.crew.chip(P.a12).word], [4, 0, true]);
      { const ages = $all('.wsj-list .wsj-row .sc .ct').filter(visible);
        check('an age at a chip\'s end is not dimmed: full opacity in the chip\'s own colour, its "·" still at 60% (L-10)',
          [ages.length > 0, ages.every(e => getComputedStyle(e).opacity === '1' && getComputedStyle(e).color === getComputedStyle(e.parentElement).color), ages.every(e => getComputedStyle(e, '::before').opacity === '0.6')], [true, true, true]); }
      // the changed files come in their own read: wait for them before reading the preview
      await until(() => $all('.wsj-prev .jp-lbl').some(l => l.textContent === 'Changed files · 2'), 5000);
      check('the preview shows the chip, the ask or next step, what happened, the changed files and the PRs with their checks',
        [!!$1('.wsj-prev .jp > .sc.full'), $all('.wsj-prev .jp-lbl').map(l => l.textContent), entryNames()],
        [true, [$all('.wsj-prev .jp-lbl')[0].textContent, 'Recent', 'Changed files · 2', 'PRs and CI'], ['api/export.go', 'api/retry.go', 'api#251 open']]);
      const prevText = $1('.wsj-prev .jp').textContent, open12 = CB.inventory.get(P.a12).asks.map(a => a.title).filter(Boolean);
      check('the preview says an ask once, and Recent does not repeat it as "Asked:"', [open12.map(t => prevText.split(t).length - 1).filter(n => n > 1), /Asked: /.test(text('.wsj-prev .jp-term'))], [[], false]);
      check('the head is the search field ⌘K has: a magnifier, the input, then only the counter and the toggle', [[...$1('.wsj-in').children].map(n => n.tagName.toLowerCase() + (n.classList[0] ? '.' + n.classList[0] : '')), $1('.wsj-in').classList.contains('pal-head'), q().classList.contains('pal-q')],
        [['svg.ic', 'input.wsj-q', 'span.wsj-n', 'span.wsj-views'], true, true]);
      const ring = el => (el ? getComputedStyle(el).borderTopColor : '');
      const youAv = $all('.wsj-list .wsj-row .av[data-st="you"]')[0], probe = document.createElement('span');
      probe.className = 'av'; probe.dataset.st = 'you'; document.body.appendChild(probe);
      check('a workspace that needs you has the ring the rail and the switcher draw (the shared avatar)', [!!youAv, ring(youAv)], [true, ring(probe)]);
      probe.remove();
      const small = $all('.wsj-list .wsj-row .av').filter(a => !a.classList.contains('wsj-askav')).map(a => { const ini = a.querySelector('.av-ini'); return [ini.textContent, a.classList.contains('av-s'), visible(ini) && ini.scrollWidth <= ini.clientWidth + 1, a.offsetWidth]; });
      check('a row\'s avatar shows its label whole, four digits too: never an empty square (N-C3)', [small.length > 0, small.filter(([, ringOnly, whole, w]) => ringOnly || !whole || w !== 24)], [true, []]);
      const longRow = document.createElement('div');
      longRow.className = 'wsj-row';
      longRow.innerHTML = shellutil.avatarHTML({ initials: '1125', state: 'idle', path: '/probe' }, { size: 24, badge: 0 });
      $1('.wsj-list').append(longRow);
      const longIni = longRow.querySelector('.av-ini');
      check('a four-digit label fits the 24px avatar', [longRow.querySelector('.av').classList.contains('av-s'), visible(longIni), longIni.scrollWidth <= longIni.clientWidth + 1], [false, true, true]);
      longRow.remove();
      const listEl = $1('.wsj-list');
      check('the list\'s edge fades only while rows are below it', listEl.hasAttribute('data-more'), listEl.scrollHeight - listEl.scrollTop - listEl.clientHeight > 4);
      check('the sheet fits a 1280 by 800 window, nothing wider than its box', fits(), []);

      type('export');
      await until(() => rows().length === 1 && !$1('.wsj-also').classList.contains('hidden'));
      check('the words narrow the rows and mark the matches; the count says so', [rows(), $1('.wsj-row mark').textContent.toLowerCase(), $1('.wsj-n').textContent], [['ACME-12'], 'export', '1 of 4 workspaces match']);
      check('Also found counts the current workspace\'s files with GET /api/findinfiles', [$1('.wsj-also-line').textContent, FINDS.slice(-1)[0]], ['2 files mention “export” in ACME-12 · ⌘⇧F to search code', 'export']);

      down(q(), 'Escape', 'Escape');
      check('Esc clears the words first', [!!dialog(), q().value, rows().length], [true, '', 4]);
      down(q(), 'ArrowDown', 'ArrowDown');
      const second = sel();
      check('↓ moves the selection and the preview follows', [second !== 'ACME-12', $1('.wsj-prev .jp-key').textContent], [true, second]);
      down(q(), 'Escape', 'Escape');
      check('Esc on no words closes it', !!dialog(), false);

      const ed = fakeTarget('monaco-editor', 'inputarea');
      ed.focus();
      modJ(ed);
      check('Mod+J opens it from an editor, which never sees the key', [!!dialog(), ed.seen], [true, []]);
      modJ(q());
      check('Mod+J again closes it, the editor getting the keyboard back', [!!dialog(), document.activeElement === ed], [false, true]);
      const term = fakeTarget('xterm', 'xterm-helper-textarea');
      term.focus();
      modJ(term);
      check('Mod+J opens it from a terminal, which never sees the key', [!!dialog(), term.seen], [true, []]);
      down(q(), 'Escape', 'Escape');

      CB.inventory.hide(P.nt, true);
      await until(() => CB.inventory.get(P.nt).hidden);
      CB.wsJump.open('tidy');
      check('a hidden workspace still matches, under Hidden', [rows(), $all('.wsj-sec .wsj-shead').map(h => h.firstChild.textContent + ' ' + h.lastChild.textContent), $1('.wsj-n').textContent], [['nt-tidy-docs'], ['Hidden 1'], '1 of 4 workspaces match']);
      CB.wsJump.close();
      CB.inventory.hide(P.nt, false);

      const ran = [];
      CB.shell.primary.register({ id: 'test-decide', order: 1, applies: it => it.key === 'ACME-14', label: () => 'Decide R-04', consequence: () => 'Sends R-04 to the agent', run: it => ran.push(it.key) });
      CB.wsJump.open('signing');
      await until(() => sel() === 'ACME-14');
      check('the Act button names the target\'s primary', $1('.wsj [data-wsj="act"]').textContent, '⌥↵Decide R-04');
      down(q(), 'Enter', 'Enter', { altKey: true });
      check('⌥⏎ runs the target\'s primary without switching', [ran, !!dialog(), S.pid], [['ACME-14'], false, 'acme-12']);
      CB.shell.primary.unregister('test-decide');

      CB.wsJump.open('web');
      await until(() => sel() === 'web');
      const realCan = CB.railPreview.canBeside;
      CB.railPreview.canBeside = () => false;
      CB.inventory.refresh();
      check('a workspace with no live agent terminal keeps Open beside in its place, off, saying why (w127b)', (b => b && [b.disabled, b.title])($1('.wsj-foot [data-wsj="beside"]')), [true, 'No live agent terminal to show beside']);
      down(q(), 'Enter', 'Enter', MOD);
      check('and ⌘⏎ does nothing there: the dialog stays', [!!dialog(), CB.railPreview.beside()], [true, '']);
      CB.railPreview.canBeside = () => true;
      CB.inventory.refresh();
      frame();
      check('one that has a live agent terminal offers it', foot().some(k => /Open beside/.test(k)), true);
      const besideAsked = [], realBeside = CB.railPreview.openBeside;
      CB.railPreview.openBeside = path => { besideAsked.push(path); return true; };
      down(q(), 'Enter', 'Enter', MOD);
      await until(() => besideAsked.length > 0);
      CB.railPreview.openBeside = realBeside;
      CB.railPreview.canBeside = realCan;
      check('⌘⏎ asks for it beside (its live agent terminal in the right slot: navcases), staying where you are', [besideAsked, S.pid, !!dialog()], [[P.web], 'acme-12', false]);
      CB.panes.hide('beside');

      CB.wsJump.open('tidy');
      await until(() => sel() === 'nt-tidy-docs');
      down(q(), 'Enter', 'Enter');
      await until(() => S.pid === 'nt-tidy-docs');
      check('⏎ opens it', [CB.ws.current(), !!dialog()], [P.nt, false]);

      await listToPreview();
      await gridCases();
      await noneCases();
      await motionCases();

      CB.prefs.set('ws.switcher', false);
      modJ(document.body);
      check('with the switcher off in Settings, Mod+J is left alone', !!dialog(), false);
      CB.prefs.set('ws.switcher', true);

      if (ERRORS.length) OUT.error = ERRORS.join('\n');
      if (!OUT.error) {
        // the reload: the cases so far and the view the app stored ride the session over it
        sessionStorage.setItem('wsjump.cases', JSON.stringify(OUT.cases));
        sessionStorage.setItem('wsjump.view', localStorage.getItem('cb.jump.view') || '');
        location.reload();
        return;
      }
    } catch (err) {
      OUT.error = String((err && err.stack) || err);
    }
    done();
  });
})();
