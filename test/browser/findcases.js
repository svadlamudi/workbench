'use strict';
// findcases.js: the browser test of the Find pane on the shared pane anatomy (findinfiles.js,
// findutil.js, pane.js), run in find.html on overviewstub.js's workspaces and findstub.js's answers:
// the slot keeps the width it has (no 460), the search line with its toggles in the field, the
// options line folded until an option is not the default, the scope chips, typing searches and the
// field keeps the keyboard, the meta line, a row per file folding its lines in place, ↓ from the
// field and J / K over the lines with the editor following, a click showing a line and Enter going
// there, the meta line's stepper ("hit 3 of 6", ‹ ›), no detail or context column at any tier (D44), Enter while maximized giving the pane its slot back, Esc in the lines hiding Find, Esc in the field clearing it and then returning to the editor, a right click's items, a line cut
// around its match when narrow, the empty states and their clicks, a bad regex, a capped answer, and
// nothing off the edge in the left slot at 240 and 300 and docked right at 380 and 520, maximized and
// docked bottom. It writes {cases: [{label, ok, got, want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(50); } return true; }
  const $1 = s => document.querySelector(s);
  const $all = s => [...document.querySelectorAll(s)];
  const text = s => ($1(s) ? $1(s).textContent.trim() : null);

  addEventListener('DOMContentLoaded', async () => {
    try {
      await until(() => READY && CB.ws.dashData() && S.pid === 'acme-12');
      const OPENS = [];
      CB.open = async (path, o = {}) => { OPENS.push([path.split('/').pop(), o.line, !!o.focus]); };
      let back = 0;
      window.focusEditor = () => { back++; };
      const pane = $1('.cb-find'), q = $1('.cb-find-q'), mask = $1('.cb-find-mask'), list = $1('.cb-find-list');
      const key = (el, k, more = {}) => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...more }));
      const type = (el, value) => { el.focus(); el.value = value; el.dispatchEvent(new Event('input', { bubbles: true })); };
      const lines = () => $all('.cb-find-list .pa-cl').filter(el => el.offsetParent);
      const files = () => $all('.cb-find-list .fi-file');
      const idle = () => until(() => !pane.hasAttribute('data-busy') && !$1('.cb-find-list .pa-sks'));
      const search = async value => { type(q, value); await sleep(350); await idle(); };
      if (WIDE) {
        CB.dock.move('find', 'right');
        CB.find.open({ focus: false });
        await sleep(300);
        CB.panes.maximize('right', true);
        dispatchEvent(new Event('resize'));
        await sleep(400);
        check(wide.label('Find, nothing typed'), wide.cut(pane), []);
        await search('retry');
        check(wide.label('Find, hits'), [$all('.cb-find-list .pa-cl').length > 0, wide.cut(pane)], [true, []]);
        return;
      }
      const causes = () => $all('.cb-find-list .fi-none .tr').map(b => b.lastElementChild.textContent.trim());
      const lastAsk = () => FIND_ASKS[FIND_ASKS.length - 1] || {};
      const pressed = sel => $1(sel).getAttribute('aria-pressed');
      const optsShown = () => !$1('.fi-opts').hidden && $1('.fi-opts').offsetHeight > 0;
      const focused = () => { const a = document.activeElement; return a === q ? 'field' : a && a.closest('.pa-cl') ? 'line ' + a.closest('.pa-cl').dataset.i : a && a.closest('.fi-file') ? 'file' : a ? a.tagName : ''; };
      // spill names what runs past the pane's edges: nothing may (a line's text is clipped by its own box)
      const spill = () => {
        const pr = pane.getBoundingClientRect();
        return $all('.cb-find *').filter(el => el.offsetParent && !el.closest('.pa-cl .c')).filter(el => { const r = el.getBoundingClientRect(); return r.width > 0 && (r.right > pr.right + 1 || r.left < pr.left - 1); }).map(el => String(el.className || el.tagName)).slice(0, 5);
      };
      const drag = (sel, dx) => {
        const r = $1(sel).getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
        $1(sel).dispatchEvent(new MouseEvent('mousedown', { clientX: x, clientY: y, bubbles: true, cancelable: true }));
        dispatchEvent(new MouseEvent('mousemove', { clientX: x + dx, clientY: y }));
        dispatchEvent(new MouseEvent('mouseup', { clientX: x + dx, clientY: y }));
      };
      const leftWidth = async w => { drag('#splitSide', w - $1('#sidebar').offsetWidth); dispatchEvent(new Event('resize')); await sleep(300); };

      // ---- the slot keeps its width; the pane with no query
      const before = $1('#sidebar').offsetWidth;
      CB.find.open({});
      await until(() => !$1('#bottom').classList.contains('hidden') && pane.offsetParent);
      await sleep(200);
      check('Find shows in the width the slot has: no widening to 460', [$1('#sidebar').offsetWidth, CB.panes.active('left')], [before, 'find']);
      check('the pane is on the shared anatomy, with no head of its own', [pane.classList.contains('tp') && pane.classList.contains('pa'), $all('.cb-find .tp-head').length, $1('.fi-search').offsetHeight], [true, 0, 36]);
      check('the group\'s head names the pane once: Find, as its title or as its tab beside another (a tab not used yet stands off, w127d2)', [$1('#bTitle').textContent, ...$all('#bottom .btab:not(.hidden):not(:disabled)').map(b => b.textContent)].filter(Boolean), ['Find']);
      { const reaches = el => { el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(), cx = r.left + r.width / 2, cy = r.top + r.height / 2, pts = [...(r.height < 24 ? [[cx, r.top - 1], [cx, r.bottom + 1]] : []), ...(r.width < 24 ? [[r.left - 1, cy], [r.right + 1, cy]] : [])]; return pts.every(([x, y]) => { const h = document.elementFromPoint(x, y); return !!h && (h === el || el.contains(h)); }); };
        check('each toggle, drawn 21x18, takes a click 1px past each of its edges (lens)', $all('.cb-find-field .cb-find-opt').map(reaches), [true, true, true]); }
      check('the toggles sit inside the field, the sliders button beside it', [$all('.cb-find-field .cb-find-opt').map(b => b.textContent), !!$1('.fi-search > [data-fi="options"]'), focused()], [['Aa', 'W', '.*'], true, 'field']);
      check('with every option the default the options line is folded', [optsShown(), pressed('[data-fi="options"]')], [false, 'false']);
      check('no query: the empty state teaches in three rows under no title (the head and the field name the pane), the meta line is away', [$all('.cb-find-list .pa-empty .eh').length, $all('.cb-find-list .pa-empty .tr').length, $1('.fi-meta').offsetHeight, (pane.closest('.dock-wrap, #sidebar, #rpanel, #bpanel') || pane).textContent.split('Find in files').length - 1 + ($1('.cb-find-q').placeholder === 'Find in files' ? 1 : 0) <= 2], [0, 3, 0, true]);

      // ---- typing searches
      await search('retry');
      check('typing searches, the field keeping the keyboard', [lastAsk().q, focused()], ['retry', 'field']);
      const narrowNow = pane.getBoundingClientRect().width <= 420;
      check('the meta line: the count left, the time right where there is room (it drops when narrow)', [text('.fi-sum'), text('.fi-ms'), narrowNow ? $1('.fi-ms').offsetWidth === 0 : $1('.fi-ms').getBoundingClientRect().right > $1('.fi-sum').getBoundingClientRect().right + 40], ['6 matches in 2 files', '14 ms', true]);
      const hitAt = i => findutil.stepLine(CB.find.results().map(m => m.ranges.length), i);
      const stepBtns = () => $all('.cb-find .fi-step .pa-ib');
      check('the stepper at the meta line\'s right: "hit 1 of 6", then ‹ ›, ‹ off on the first hit', [text('.fi-pos'), stepBtns().map(b => [b.title, b.disabled]), $1('.fi-step').getBoundingClientRect().left >= $1('.fi-sum').getBoundingClientRect().right - 1, $all('.cb-find .pa-detail, .cb-find .pa-ctx').length],
        ['hit 1 of 6', [['Previous hit (K)', true], ['Next hit (J)', false]], true, 0]);
      check('a row per file: its name, its folder, its matches', files().map(f => [f.querySelector('.tp-tx').firstChild.textContent, f.querySelector('.d').textContent, f.querySelector('.tp-ev').textContent]), [['retry.go', 'api/worker', '5'], ['upload.ts', 'web/src', '1']]);
      check('file rows are 26 high, code lines 22 and mono, the first line picked', [files()[0].offsetHeight, lines()[0].offsetHeight, /mono/i.test(getComputedStyle(lines()[0]).fontFamily), lines().map(l => l.classList.contains('sel'))], [26, 22, true, [true, false, false, false]]);
      check('a line: its number in the gutter, its matches marked', [lines()[1].querySelector('.ln').textContent, lines()[1].querySelector('.c').textContent, lines()[1].querySelectorAll('mark').length], ['42', 'for retry := 0; retry < max; retry++ {', 3]);

      // ---- the toggles
      $1('[data-opt="case"]').dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
      $1('[data-opt="case"]').click();
      await sleep(100); await idle();
      check('a toggle presses in the field and searches again, the field keeping the keyboard', [pressed('[data-opt="case"]'), lastAsk().case, focused()], ['true', '1', 'field']);
      $1('[data-opt="case"]').click();
      await sleep(100); await idle();
      check('and releases', [pressed('[data-opt="case"]'), lastAsk().case === undefined, lines().length], ['false', true, 4]);

      // ---- the options line
      $1('[data-fi="options"]').click();
      check('the sliders button unfolds the options line: the mask and the scope chips', [optsShown(), pressed('[data-fi="options"]'), $all('.fi-opts .pa-fc:not(.pa-fcm)').map(c => [c.textContent, c.getAttribute('aria-pressed'), c.disabled])],
        [true, 'true', [['Project', 'true', false], ['Repository', 'false', true], ['Folder', 'false', true]]]);
      $1('[data-fi="options"]').click();
      check('and folds it again', [optsShown(), pressed('[data-fi="options"]')], [false, 'false']);
      CB.find.open({ query: 'retry', dir: 'api/worker' });
      await sleep(100); await idle();
      check('a scope that is not the default keeps the line open: the folder\'s chip pressed, the search in it', [optsShown(), $all('.fi-opts .pa-fc:not(.pa-fcm)').map(c => c.getAttribute('aria-pressed')), lastAsk().dir, text('.cb-find-list .pa-empty .eh')],
        [true, ['false', 'false', 'true'], 'api/worker', 'Nothing matches retry']);
      $1('[data-fi="options"]').click();
      check('the sliders button cannot fold a line with an option set', optsShown(), true);
      check('nothing found in a folder: the cause is a click', causes(), ['Only api/worker/: search the project']);
      $1('.fi-opts [data-fi-scope="project"]').click();
      await sleep(100); await idle();
      check('the Project chip searches the project again', [CB.find.options().scope, lastAsk().dir === undefined, lines().length], ['project', true, 4]);
      check('the line folds once every option is the default again', [optsShown(), pressed('[data-fi="options"]')], [false, 'false']);

      // ---- a file row folds in place
      const opens = OPENS.length;
      files()[0].querySelector('.tp-cr').click();
      check('a click on a file row folds its lines in place and goes nowhere', [lines().length, files()[0].querySelector('.tp-cr').getAttribute('aria-expanded'), OPENS.length - opens, CB.find.folded().length], [1, 'false', 0, 1]);
      files()[0].querySelector('.tp-cr').focus();
      key(files()[0].querySelector('.tp-cr'), 'Enter');
      check('Enter on it unfolds them', [lines().length, files()[0].querySelector('.tp-cr').getAttribute('aria-expanded'), focused()], [4, 'true', 'file']);

      // ---- the keys
      q.focus();
      OPENS.length = 0;
      key(q, 'ArrowDown');
      await sleep(50);
      check('↓ from the field steps into the lines: the picked one takes the keyboard and shows in the editor', [focused(), OPENS], ['line 0', [['retry.go', 11, false]]]);
      key(document.activeElement, 'j');
      await sleep(50);
      check('J moves to the next line and the editor follows, the stepper counting hits', [focused(), lines().map(l => l.classList.contains('sel')), OPENS[OPENS.length - 1], text('.fi-pos')], ['line 1', [false, true, false, false], ['retry.go', 41, false], hitAt(1)]);
      key(document.activeElement, 'ArrowDown');
      key(document.activeElement, 'k');
      await sleep(50);
      check('the arrows and K move too', [focused(), OPENS[OPENS.length - 1]], ['line 1', ['retry.go', 41, false]]);
      key(document.activeElement, 'Enter');
      await sleep(50);
      check('Enter on a line goes there, the keyboard to the editor', OPENS[OPENS.length - 1], ['retry.go', 41, true]);
      key(document.activeElement, 'k');
      key(document.activeElement, 'k');
      check('K past the first line is its file row', focused(), 'file');
      key(document.activeElement, 'k');
      check('and from the first row back in the field', focused(), 'field');
      lines()[3].click();
      await sleep(50);
      check('a click on a line shows it in the editor, picked with the fill and the hairline', [OPENS[OPENS.length - 1], lines()[3].classList.contains('sel'), getComputedStyle(lines()[3]).boxShadow !== 'none', focused()], [['upload.ts', 8, false], true, true, 'line 3']);
      lines()[3].dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      await sleep(50);
      check('a double click goes there', OPENS[OPENS.length - 1], ['upload.ts', 8, true]);
      stepBtns()[0].click();
      await sleep(50);
      const atPrev = [text('.fi-pos'), OPENS[OPENS.length - 1], lines().findIndex(l => l.classList.contains('sel'))];
      stepBtns()[1].click();
      await sleep(50);
      check('‹ and › step hit by hit across files, the editor following without the keyboard', [atPrev, text('.fi-pos'), OPENS[OPENS.length - 1], lines().findIndex(l => l.classList.contains('sel')), stepBtns()[1].disabled],
        [[hitAt(2), ['retry.go', lines()[2].querySelector('.ln').textContent - 1, false], 2], hitAt(3), ['upload.ts', 8, false], 3, true]);
      key(lines()[3], '/');
      check('/ is back in the field', focused(), 'field');

      // ---- right click = the row's items
      const items = () => $all('.cb-menu .mi').map(x => (x.querySelector('.ml') || x).textContent.trim().replace(/\s*↵$/, ''));
      lines()[0].dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 60, clientY: 200 }));
      await sleep(50);
      check('a right click on a line is its menu', items(), ['Open', 'Copy path', 'Copy line']);
      CB.menu.close();
      files()[0].dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 60, clientY: 200 }));
      await sleep(50);
      check('and on a file row its own', items(), ['Open', 'Fold', 'Fold all', 'Copy path']);
      CB.menu.close();

      // ---- Esc
      lines()[0].focus();
      back = 0;
      key(lines()[0], 'Escape');
      check('Esc in the lines hides Find and returns to the editor, once', [back, $1('#bottom').classList.contains('hidden')], [1, true]);
      CB.find.open({});
      await sleep(100); await idle();
      check('Find shown again keeps its search', [lines().length, focused()], [4, 'field']);
      q.focus();
      key(q, 'Escape');
      check('Esc in the field clears it first', [q.value, back, $all('.cb-find-list .pa-empty .tr').length, lines().length], ['', 1, 3, 0]);
      key(q, 'Escape');
      check('and then returns to the editor', back, 2);

      // ---- narrow: a line is cut around its match; nothing off the edge
      await search('retry');
      await leftWidth(240);
      await sleep(200);
      const long = lines()[2], mark = long.querySelector('mark').getBoundingClientRect(), box = long.getBoundingClientRect();
      check('at 240 a long line is cut around its match: the match is inside the row', [Math.round($1('#sidebar').offsetWidth), long.querySelector('.c').textContent.startsWith('…'), mark.width > 0 && mark.right <= box.right && mark.left >= box.left], [240, true, true]);
      check('at 240 nothing runs off the edge', spill(), []);
      $1('[data-fi="options"]').click();
      await sleep(100);
      check('at 240 the scope chips fold into one menu button beside the mask', [$all('.fi-opts .pa-fc:not(.pa-fcm)').filter(c => c.offsetParent).length, text('.fi-opts .pa-fcm'), spill()], [0, 'Project', []]);
      $1('[data-fi="options"]').click();
      await leftWidth(300);
      check('at 300 nothing runs off the edge', [Math.round($1('#sidebar').offsetWidth), spill()], [300, []]);
      await leftWidth(340);

      // ---- nothing found: each likely cause is a click
      $1('[data-opt="regex"]').click();
      $1('[data-fi="options"]').click();
      type(mask, '*.go, !*_test.go');
      await search('nothing');
      check('nothing found: the title names the query, the causes are lines to click', [text('.cb-find-list .fi-none .eh'), causes(), optsShown(), text('.fi-sum')],
        ['Nothing matches nothing', ['Regex is on: turn it off', 'The mask leaves out tests: clear it'], true, 'No matches']);
      $all('.cb-find-list .fi-none .tr')[0].click();
      await sleep(100); await idle();
      check('a click on "Regex is on" turns it off and searches again', [pressed('[data-opt="regex"]'), lastAsk().regex === undefined, causes()], ['false', true, ['The mask leaves out tests: clear it']]);
      $all('.cb-find-list .fi-none .tr')[0].click();
      await sleep(100); await idle();
      check('a click on the mask\'s line clears it; with no cause left the note says so', [mask.value, lastAsk().mask === undefined, $all('.cb-find-list .fi-none .tr').length, /No option narrows/.test(text('.cb-find-list .fi-none .tnote'))], ['', true, 0, true]);
      $1('[data-fi="options"]').click();
      check('and the options line folds again', optsShown(), false);

      // ---- a failed search, a capped one, a slow one
      $1('[data-opt="regex"]').click();
      await search('ret(');
      check('a bad regex says so in words, the cause in mono', [text('.fi-banner .pa-err .l1'), /Unmatched/.test(text('.fi-banner .pa-err .why') || ''), text('.fi-banner .pa-err .tp-btn'), $1('.fi-meta').offsetHeight], ['The regular expression does not parse', true, 'Turn regex off', 0]);
      $1('.fi-banner .pa-err .tp-btn').click();
      await sleep(100); await idle();
      check('its button turns regex off and searches again', [pressed('[data-opt="regex"]'), $all('.fi-banner .pa-err').length, text('.cb-find-list .fi-none .eh')], ['false', 0, 'Nothing matches ret(']);
      await search('many');
      check('a capped answer says so', [text('.fi-sum'), text('.fi-ms'), /stopped at its cap/.test(text('.cb-find-list .fi-note') || '')], ['6+ matches in 2 files', 'capped · 41 ms', true]);
      type(q, 'slow');
      await until(() => pane.hasAttribute('data-busy'), 3000);
      check('while it searches: the hairline and the word', [pane.hasAttribute('data-busy'), text('.fi-sum')], [true, 'Searching…']);
      await idle();
      check('and both go once it answered', [pane.hasAttribute('data-busy'), text('.fi-sum')], [false, 'No matches']);

      // ---- docked right at 380 and 520, maximized, docked bottom
      await search('retry');
      CB.dock.move('find', 'right');
      // the left slot Find left stays shut (Z6-10): Files keeps it open, as before, so the right slot has the width asked
      CB.panes.show('project');
      CB.find.open({ focus: false });
      await sleep(300);
      for (const w of [380, 520]) {
        setRightWidth(w); dispatchEvent(new Event('resize')); await sleep(300);
        check(`docked right at ${w}: the lines show, nothing off the edge`, [Math.round(pane.getBoundingClientRect().width) <= w, lines().length, spill()], [true, 4, []]);
      }
      CB.panes.maximize('right', true);
      dispatchEvent(new Event('resize'));
      await sleep(300);
      // pa-scale (D43) with D44: the tier is the pane's own, and every tier is the list of hits
      const tierIs = () => { const r = pane.getBoundingClientRect(); return [pane.dataset.tier, paneutil.tierOf(r.width, r.height)]; };
      const noCols = () => $all('.cb-find .pa-detail, .cb-find .pa-ctx, .cb-find .fi-detail, .cb-find .fi-ctx').length;
      const mw = pane.getBoundingClientRect().width, lr = list.getBoundingClientRect();
      check('wide (maximized): still the list, the hits one line each under their file with the full width, no detail or context column, nothing off the edge',
        [mw > 700, tierIs(), lines().length, files().length, noCols(), Math.round(lr.width) >= Math.round(mw) - 2, lines().every(l => l.offsetHeight === 22 && Math.round(l.getBoundingClientRect().width) >= Math.round(mw) - 2), spill()],
        [true, ['wide', 'wide'], 4, 2, 0, true, true, []]);
      check('wide, the options are back under the search line, folded while every option is the default; the search and meta lines on top with the stepper',
        [$1('.fi-opts').previousElementSibling === $1('.fi-search'), optsShown(), $1('.cb-find [data-fi="options"]').offsetWidth > 0, $1('.cb-find .fi-meta').getBoundingClientRect().bottom <= lr.top + 1, /^hit \d of 6$/.test(text('.fi-pos')), $1('.fi-ms').offsetWidth > 0],
        [true, false, true, true, true, true]);
      lines()[0].focus();
      key(lines()[0], 'j');
      await sleep(100);
      check('wide, J steps to the next hit and the editor follows; the pane stays maximized', [focused(), OPENS[OPENS.length - 1], CB.panes.maximized('right')], ['line 1', ['retry.go', 41, false], true]);
      check('the collapsed line is the matches found', [CB.pane.summaryOf('find'), /^\d+\+? match(es)?$/.test(CB.pane.summaryOf('find'))], [findutil.summaryLine({ hits: +(/\d+/.exec(text('.fi-sum')) || [0])[0], query: q.value }), true]);
      key(document.activeElement, 'Enter');
      await sleep(300);
      check('Enter on a hit while maximized opens it and gives the pane its slot back', [OPENS[OPENS.length - 1], CB.panes.maximized('right'), pane.getBoundingClientRect().width < mw], [['retry.go', 41, true], false, true]);
      CB.panes.maximize('right', true);
      dispatchEvent(new Event('resize'));
      await sleep(300);
      lines()[3].click();
      await sleep(300);
      check('and so does a click on a hit', [OPENS[OPENS.length - 1], CB.panes.maximized('right')], [['upload.ts', 8, true], false]);
      dispatchEvent(new Event('resize'));
      await sleep(300);
      check('medium and narrower: the same list', [tierIs()[0] === tierIs()[1], ['narrow', 'medium'].includes(tierIs()[0]), lines().length, noCols()], [true, true, 4, 0]);
      CB.dock.move('find', 'bottom');
      CB.find.open({ focus: false });
      dispatchEvent(new Event('resize'));
      await sleep(400);
      check('docked bottom the slot head says Find once: the group\'s own tab line hides while Find is its one tab', [!!$1('#bottom > .bhead').offsetParent, $all('#bpanel .pane-head, #bpanel .slot-head').length <= 1], [false, true]);
      // with the agent and the terminals docked elsewhere, Find is the bottom slot's one pane
      CB.dock.move('agent', 'right'); CB.dock.move('terminal', 'right');
      CB.find.open({ focus: false });
      await sleep(300);
      const bottomTabs = $all('.pane-head[data-slot="bottom"] .pane-tabs > *');
      check('Z7-21: alone in the bottom slot, Find is a plain pane title, not a boxed tab', bottomTabs.length === 1 ? [bottomTabs[0].tagName, bottomTabs[0].className, bottomTabs[0].textContent] : bottomTabs.map(e => e.textContent),
        ['SPAN', 'pane-title', 'Find']);
      CB.dock.move('agent', 'bottom'); CB.dock.move('terminal', 'bottom');
      CB.find.open({ focus: false });
      await sleep(300);
      // beside the left and right panes the bottom slot is under 760: hide them so the short tier shows
      for (const slot of ['left', 'right']) CB.panes.minimize(slot);
      dispatchEvent(new Event('resize'));
      await sleep(400);
      const bt = tierIs(), bw = Math.round(pane.getBoundingClientRect().width);
      const groups = () => $all('.cb-find .fi-group'), gl = () => [...new Set(groups().map(g => Math.round(g.getBoundingClientRect().left)))];
      if (bt[0] === 'short') {
        check(`short (docked bottom, ${bw} wide): the file groups flow into columns, each whole, the search and meta lines on top, no detail or context column, nothing off the edge`,
          [!!pane.closest('#bpanel'), bt, gl().length, lines().length, noCols(), groups().every(g => g.getClientRects().length === 1), $1('.cb-find .fi-meta').getBoundingClientRect().bottom <= list.getBoundingClientRect().top + 1, spill()],
          [true, ['short', 'short'], 2, 4, 0, true, true, []]);
        const n0 = OPENS.length;
        lines()[2].click();
        await sleep(100);
        check('short, a click on a hit shows it in the editor', [OPENS.length - n0, OPENS[OPENS.length - 1][2], lines()[2].classList.contains('sel')], [1, false, true]);
      } else check(`docked bottom the pane does not reach the short tier in this window (${bt[0]}, ${bw} wide): the list, nothing off the edge`, [bt[0] === bt[1], lines().length, noCols(), spill()], [true, 4, 0, []]);
      OUT.tiers = { maximized: Math.round(mw), bottom: bt };
      CB.dock.reset();
      await sleep(200);
      if (!WIDE) { // MO-flows-10 (b8deep r21): results arriving, the head's count, the tree's branch badge
        const durs = el => (el ? el.getAnimations().filter(x => !(x instanceof CSSAnimation) && !(x instanceof CSSTransition)).map(x => x.effect.getTiming().duration).sort((x, y) => x - y) : null);
        const endAll = () => { for (const x of document.getAnimations()) x.finish(); };
        const drawn = (root, test) => new Promise(resolve => {
          const mo = new MutationObserver(() => { const v = test(); if (v) { mo.disconnect(); resolve(v); } });
          mo.observe(root, { childList: true, subtree: true, attributes: true, characterData: true });
          setTimeout(() => { mo.disconnect(); resolve(null); }, 8000);
        });
        const sum = $1('.cb-find .fi-sum'), groupOf = rel => $all('.cb-find-list .fi-group').find(g => !g.classList.contains('mo-ghost') && g.querySelector(`.pa-row[data-file$="/${rel}"]`));
        CB.find.open({ focus: false });
        await search('nothing-here');
        endAll();
        CB.motion.reduced(false);
        try {
          const ms = $1('.cb-find .fi-ms');
          const arrived = drawn(list, () => groupOf('api/b.go') && [durs(list.querySelector('.fi-groups')), $all('.cb-find-list .fi-group').map(durs), sum.textContent, durs(sum), sum.classList.contains('mo-n'), ms.textContent, durs(ms)]);
          type(q, 'mo-a');
          check('MO-flows-10: results arriving where there were none fade in as one block, no row on its own; the head\'s count cross-fades in tabular figures, its time fades',
            await arrived, [[120], [[], []], '3 matches in 2 files', [100], true, '5 ms', [100]]);
          await idle();
          endAll();
          const swapped = drawn(list, () => { const gh = list.querySelector('.fi-group.mo-ghost'); return groupOf('api/c.go') && gh && [gh.inert, durs(gh), durs(groupOf('api/c.go')), durs(groupOf('api/a.go'))]; });
          type(q, 'mo-b');
          check('MO-flows-10: a new answer moves the files in place: the gone file leaves as a ghost no one can click, the new one comes in, the kept one stays still',
            await swapped, [true, [120], [120], []]);
          await idle();
          endAll();
          const big = drawn(list, () => $all('.cb-find-list .fi-group').length === 70 && [$all('.cb-find-list .fi-group').every(g => !durs(g).length), list.querySelectorAll('.mo-ghost').length, sum.textContent]);
          type(q, 'mo-big');
          check('MO-flows-10: more than 60 rows: no row moves on its own, no ghosts; the head counts', await big, [true, 0, '70 matches in 70 files']);
          await idle();
          endAll();
          // a failure comes over the list by its height and fades in; the answer after it takes it away by its height
          const banner = $1('.cb-find .fi-banner'), body0 = $1('.cb-find .fi-body');
          $1('[data-opt="regex"]').click();
          await idle();
          endAll();
          const failed = drawn(banner, () => { const e = banner.querySelector('.pa-err:not(.mo-ghost)'); return e && durs(e); });
          type(q, 'zeta(');
          check('MO-flows-10: a failure comes over the list by its height (--motion-size) and fades in (--motion-fast)', await failed, [120, 170]);
          await idle();
          endAll();
          const cleared = drawn(banner, () => { const e = banner.querySelector('.pa-err.mo-ghost'); return e && [e.inert, durs(e), !!body0.isConnected]; });
          type(q, 'mo-a');
          check('MO-flows-10: the answer after it takes the failure away by its height, a ghost no one can click', await cleared, [true, [120, 170], true]);
          await idle();
          endAll();
          $1('[data-opt="regex"]').click();
          await idle();
          endAll();
          CB.dock.move('find', 'bottom');
          // the left slot Find left stays shut (Z6-10): the tree is shown for its badge
          CB.panes.show('project');
          await sleep(200);
          const was = { branch: S.status.branch, dirty: S.status.dirty };
          if (!was.branch) S.status.branch = 'main';
          S.status.dirty = false;
          renderTree();
          endAll();
          S.status.branch = 'me/KEY-1-other';
          S.status.dirty = true;
          renderTree();
          const b = $1('#tree .trow.root .tbranch'), star = b && b.nextElementSibling;
          check('MO-flows-10: the tree\'s branch badge drawn again with a new branch cross-fades its words and eases its width; the uncommitted star comes in',
            [!!$1('#tree').offsetParent, b.textContent, durs(b), star && star.classList.contains('tdirty') && durs(star)], [true, 'me/KEY-1-other', [100, 170], [120, 170]]);
          endAll();
          S.status.dirty = false;
          renderTree();
          const gone = $1('#tree .trow.root .tdirty');
          check('MO-flows-10: the star leaves as a ghost no one can click', gone && [gone.inert, durs(gone)], [true, [120, 170]]);
          endAll();
          Object.assign(S.status, was);
          renderTree();
          endAll();
          renderTree();
          check('a badge unchanged draws with nothing moving', document.getAnimations().filter(x => $1('#tree').contains(x.effect.target)).length, 0);
        } finally { CB.motion.reduced(null); CB.dock.reset(); }
      }
      if (!WIDE) {
        // a reload: no project shows yet while Workbench boots, so the list is the loading skeleton,
        // never "No project open"; that is said once it booted with none
        CB.find.open({ focus: false });
        await sleep(100);
        const pid = S.pid;
        CB.boot.done = false;
        S.pid = null;
        CB.emit('project');
        await sleep(50);
        const during = [!!$1('.cb-find-list .pa-sks, .cb-find-list .pa-sk') || !list.textContent.trim(), /No project open/.test(list.textContent)];
        CB.boot.done = true;
        CB.emit('booted');
        await sleep(50);
        const after = /No project open/.test(list.textContent);
        S.pid = pid;
        CB.emit('booted');
        check('owner: while Workbench boots with no project shown yet, Find shows nothing or the skeleton, not "No project open"; once booted with none it says so',
          [during, after], [[true, false], true]);
      }
      check('no error on the page', ERRORS, []);
    } catch (err) { OUT.error = String((err && err.stack) || err); } finally {
      OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
      $1('#out').textContent = JSON.stringify(OUT);
    }
  });
})();
