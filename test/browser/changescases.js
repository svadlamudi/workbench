'use strict';
// changescases.js: the browser test of the Changes pane on the shared pane anatomy (changes.js,
// pane.js), run in changes.html on changesstub.js's changes of ACME-12 (six files of two repos and a
// deleted one, seven changes, three commits behind origin/main): the one pane head with the review's
// progress and its bar, no round strip and no menu button of the pane's own; the tabs All | Not
// committed; the chips Every file | To review | Commented and the Filter menu they fold into; the
// workspace behind as the top bar's Pull alone, no notice in the pane; the branch cut before its key; a repo's label and its fold; a file's row: glyph, status
// letter, neutral name, folder, comments, size; the pane is a list (D44): a click, Enter and O open
// its diff in the editor's preview tab, a double click takes the keyboard to it, J / K move and the diff follows; no
// detail, diff or comment text in the pane at any tier; Space ticks reviewed; Esc goes back to the
// editor; a right click is the row's menu; the head's menu and the slot head's ⋯; empty, loading and
// error; and nothing past the pane's edge in the left slot at 260 and 320, moved right at 380 and
// 520, maximized (the table File, Change, comments, Reviewed once a row has a word, Folder; Enter restoring the pane), short (a column per repo) and docked bottom. It writes {cases: [{label, ok, got, want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  // W120b: needOf is the width el's box needs to hold its words whole, from its content box's left to
  // its words' right, its padding and border back under border-box; fitsIn tells its words end inside
  // its content box, to 0.01px (wbutil.overflows' measure, read here on its own)
  const pxOf = v => parseFloat(v) || 0;
  const needOf = el => {
    const cs = getComputedStyle(el), r = document.createRange();
    r.selectNodeContents(el);
    const w = r.getBoundingClientRect().right - (el.getBoundingClientRect().left + pxOf(cs.borderLeftWidth) + pxOf(cs.paddingLeft));
    return cs.boxSizing === 'border-box' ? w + pxOf(cs.paddingLeft) + pxOf(cs.paddingRight) + pxOf(cs.borderLeftWidth) + pxOf(cs.borderRightWidth) : w;
  };
  const fitsIn = el => { const cs = getComputedStyle(el), r = document.createRange(); r.selectNodeContents(el); return r.getBoundingClientRect().right <= el.getBoundingClientRect().right - pxOf(cs.borderRightWidth) - pxOf(cs.paddingRight) + 0.01; };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(50); } return true; }
  const q = s => document.querySelector(s);
  const qa = s => [...document.querySelectorAll(s)];
  const words = el => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
  const files = () => qa('#cvList .cvp-file');
  const names = () => qa('#cvList .cvp-file .cvp-n').map(words);
  const row = name => files().find(r => words(r.querySelector('.cvp-n')) === name);
  const btn = name => row(name).querySelector('.tp-cr');
  const press = name => btn(name).click();
  const key = (el, k, more = {}) => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...more }));
  const picked = () => qa('#cvList .pa-row.sel .cvp-n').map(words);
  // inPane counts what D44 keeps out of the pane: a row open in place, a detail or context column, a file's path, diff or comment lines
  const inPane = () => qa('#cvPane .tp-crx, #cvPane .pa-row[data-open], #cvPane .pa-detail, #cvPane .pa-ctx, #cvPane .cvp-cm, #cvPane .cvp-path, #cvPane [data-pa="cv-open"], #cvPane [data-pa="cv-reviewed"]').length;
  const reviewTabs = () => qa('.eg-tab.review').map(t => (t.classList.contains('preview') ? 'preview' : 'kept'));
  const head = () => [words(q('#viewChanges .tp-head .pa-keyt')), words(q('#viewChanges .tp-head .pa-q'))];
  const segs = () => qa('#viewChanges .pa-meta .tp-segi').map(i => i.dataset.st);
  const tabs = () => qa('#viewChanges .tp-tab').map(t => [t.firstChild.textContent, words(t.querySelector('.tp-c')), t.getAttribute('aria-selected')]);
  const chips = () => qa('#viewChanges .pa-bar > .pa-fc:not(.pa-fcm)').map(c => [c.firstChild.textContent, words(c.querySelector('em')), c.getAttribute('aria-pressed')]);
  const chip = id => q(`#viewChanges .pa-bar > [data-cv-fc="${id}"]`);
  const repos = () => qa('#cvList .cvp-repo').map(r => [words(r.querySelector('.cvp-rn')), words(r.querySelector('.n'))]);
  const menu = () => qa('.cb-menu [role="menuitem"], .cb-menu .mi, #menu:not(.hidden) > div:not(.msep)').map(words).filter(Boolean);
  const closeMenus = () => { if (CB.menu.isOpen()) CB.menu.close(); hideMenu(); };
  // textEdges are the left edges, to the pixel, where the words of an open menu's rows start (T2-B,
  // Z6-16: one, the layout items' icons in the menu's column and not in their words)
  const textEdges = () => [...new Set([...document.querySelectorAll('#menu .cb-mi .cb-mlabel')].map(l => {
    const t = document.createTreeWalker(l, NodeFilter.SHOW_TEXT, { acceptNode: n => (n.textContent.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP) }).nextNode(), r = document.createRange();
    r.selectNodeContents(t);
    return Math.round(r.getClientRects()[0].left);
  }))];
  const shownPath = () => (CB.groups.activeKind() === 'review' ? String(CB.groups.activePath()).split('/').pop() : '');
  // spill names what runs past the pane's edges and is not cut by a box inside it: nothing may
  const spill = () => {
    const pane = q('#cvPane'), pr = pane.getBoundingClientRect();
    const cut = el => { for (let p = el.parentElement; p && p !== pane; p = p.parentElement) { if (getComputedStyle(p).overflowX !== 'visible') { const b = p.getBoundingClientRect(); if (b.right <= pr.right + 1 && b.left >= pr.left - 1) return true; } } return false; };
    const out = qa('#cvPane *').filter(el => el.offsetParent).filter(el => { const r = el.getBoundingClientRect(); return r.width > 0 && (r.right > pr.right + 1 || r.left < pr.left - 1); }).filter(el => !cut(el)).map(el => el.id || el.className || el.tagName);
    const clipped = qa('#cvPane .tp-head, #cvPane .tp-tabs, #cvPane .pa-bar, #cvPane .pa-note').filter(el => el.offsetParent && el.scrollWidth > el.clientWidth + 1).map(el => el.className);
    return [Math.round(pr.width), out.slice(0, 4), clipped];
  };

  addEventListener('DOMContentLoaded', async () => {
    try {
      const { SPACE } = ROUNDS;
      await until(() => READY && S.pid === 'acme-12' && !!CB.reviews.state(SPACE) && files().length === 7);
      // the pane counted and the branch's Pull read: the top bar's Pull is where it shows (no pane notice)
      await until(() => tabs().length === 2 && tabs()[1][1] === '1' && !q('#tbPull').classList.contains('hidden'));
      if (WIDE) {
        CB.dock.move('changes', 'right');
        await sleep(300);
        CB.panes.show('changes');
        await until(() => !!q('#rpanel #cvPane') && !!q('#cvPane').offsetParent);
        CB.panes.maximize('right', true);
        dispatchEvent(new Event('resize'));
        // the cut is measured on the maximized table, or it measures nothing: wait for that layout
        await until(() => { dispatchEvent(new Event('resize')); CB.draws.flush(); return q('#cvPane').dataset.tier === 'wide' && q('#cvPane').dataset.cols === 'table'; }, 5000);
        check('2560 maximized: the Changes pane is the wide table', [q('#cvPane').dataset.tier, q('#cvPane').dataset.cols], ['wide', 'table']);
        check(wide.label('Changes'), wide.cut(q('#cvPane')), []);
        return;
      }

      check('the pane is on the shared anatomy, its slot head naming it once', [q('#cvPane').className, qa('#viewChanges .tp-head').length, words(q('#viewChanges .cv-head')), qa('#lpHead [data-act="menu"]').length], ['tp pa cvp', 1, 'Changes', 1]);
      check('the head names the branch against its base, with its menu and the review\'s progress', [head(), !!q('#viewChanges .tp-head button.tp-key[aria-haspopup="menu"] .pa-ic'), !!q('#viewChanges .tp-head .cvp-bi')], [['me/ACME-12 vs origin/main', '0 of 7 files reviewed'], true, true]);
      check('the progress bar has a segment per change, none reviewed', segs(), Array(7).fill('none'));
      check('the round strip is gone, and the pane has no refresh, fold or menu button of its own', qa('#viewChanges .cv-rv, #viewChanges .cv-rd, #viewChanges [data-act="sendnow"], #viewChanges [data-act="refresh"], #viewChanges [data-act="more"], #viewChanges .cv-seg').length, 0);
      check('the tabs are All and Uncommitted, each with its files', tabs(), [['All', '7', 'true'], ['Uncommitted', '1', 'false']]);
      check('the chips are Every file, To review and Commented', chips(), [['Every file', '', 'true'], ['To review', '6', 'false'], ['Commented', '1', 'false']]);
      check('the change arrows keep to the toolbar, their funnel gone for the To review chip', [q('#viewChanges .pa-bar').contains(q('#tbNav')), getComputedStyle(q('#chgFilter')).display], [true, 'none']);
      check('a repo\'s label counts its files reviewed, the unit of the head, the tabs and the rows', repos(), [['api', '0 of 3'], ['web', '0 of 4']]);
      check('the stepper names its unit, changes, or in a narrow pane shows no count at all: never a bare 2/7 beside the files',
        [q('#chgPos').title.includes('changes'), getComputedStyle(q('#chgPos')).display === 'none' || /^change (-|\d+) of \d+$/.test(words(q('#chgPos')))], [true, true]);
      check('a row is its status letter, name, folder and size', files().map(r => [words(r.querySelector('.cvp-l')), words(r.querySelector('.cvp-n')), words(r.querySelector('.cvp-d')), words(r.querySelector('.pa-stat')), r.dataset.st]),
        [['M', 'README.md', '', '+4', 'open'], ['A', 'export.go', '', '+96', 'open'], ['M', 'store.go', '', '+3 −1', 'open'], ['M', 'app.js', '', '+9 −1', 'open'], ['A', 'ExportButton.tsx', 'src/invoices', '+41', 'open'], ['D', 'old.ts', 'src', '', 'none'], ['U', 'notes.txt', '', '+2', 'open']]);
      check('the names are one neutral colour whatever the git status, the rows 26 high', [new Set(['README.md', 'export.go', 'notes.txt'].map(n => getComputedStyle(row(n).querySelector('.cvp-n')).color)).size, qa('#cvList .cv-A, #cvList .cv-M, #cvList .cv-U').length, Math.round(btn('export.go').getBoundingClientRect().height)], [1, 0, 26]);
      check('a file\'s comments are one grey count', [words(row('store.go').querySelector('.tp-cr .pa-cmt')), qa('#cvList .tp-cr .pa-cmt').length], ['2', 1]);
      check('no Pull notice in the pane: the top bar\'s Pull is the one place, with the count behind', [q('#viewChanges .pa-note [data-pa="cv-pull"]'), /behind origin\/main/.test(words(q('#viewChanges'))), q('#tbPull').classList.contains('hidden'), words(q('#tbPull .cv-pull-n'))], [null, false, false, '3']);

      // J / K move and the diff follows
      btn('README.md').focus();
      key(document.activeElement, 'j');
      await until(() => shownPath() === 'export.go', 30000);
      check('J moves to the next row, picks it, and its diff follows in the editor\'s preview tab, the keyboard staying in the list', [words(document.activeElement.querySelector('.cvp-n')), picked(), shownPath(), reviewTabs(), inPane()], ['export.go', ['export.go'], 'export.go', ['preview'], 0]);
      key(document.activeElement, 'k');
      await until(() => shownPath() === 'README.md', 30000);
      check('K moves back, the diff with it in the same tab', [words(document.activeElement.querySelector('.cvp-n')), shownPath(), reviewTabs()], ['README.md', 'README.md', ['preview']]);
      key(document.activeElement, 'ArrowDown');
      await until(() => shownPath() === 'export.go', 30000);
      check('the arrows do the same', [picked(), shownPath()], [['export.go'], 'export.go']);

      // a click opens the diff
      press('store.go');
      await until(() => shownPath() === 'store.go', 30000);
      check('a click opens the file\'s diff in the preview tab and picks its row; nothing opens in the pane', [shownPath(), picked(), reviewTabs(), inPane(), btn('store.go').getAttribute('aria-expanded')], ['store.go', ['store.go'], ['preview'], 0, 'false']);
      press('export.go');
      await until(() => shownPath() === 'export.go', 30000);
      check('the next click replaces it: one row picked, one preview tab', [picked(), reviewTabs()], [['export.go'], ['preview']]);
      // the editor's file count while a switch waits for the changes (perf-r19): nothing at first, then
      // "Loading files…", never "No files"; its place in the list once they land
      await until(() => !!q('.cb-rv-files') && /^file \d of 7$/.test(q('.cb-rv-files').textContent), 30000);
      CHG.hold = true;
      S.changes = null; // as a switch leaves it, the open diff kept (a switch puts the next workspace's tabs in its place)
      waitSwitch(S.pid);
      const countAt = [q('.cb-rv-files').textContent];
      await sleep(paneutil.LOADING_AFTER + 120);
      countAt.push(q('.cb-rv-files').textContent);
      const read = loadChanges();
      CHG.release();
      await read;
      await until(() => files().length === 7);
      countAt.push(/^file \d of 7$/.test(q('.cb-rv-files').textContent));
      check('the editor\'s file count while a switch waits: nothing, then Loading files…, then its place', countAt, ['', 'Loading files…', true]);
      const nextB = q('#chgNext'), stepped = shownPath();
      check('the toolbar keeps its change arrows', [!!nextB, !!q('#chgPrev')], [true, true]);

      // right click = the row's menu
      const r0 = btn('export.go').getBoundingClientRect();
      btn('export.go').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r0.left + 40, clientY: r0.top + 8 }));
      const byRight = menu();
      closeMenus();
      check('a right click opens the row\'s actions, the row having no ⋯ of its own', [byRight, qa('#cvList [data-pa="more"]').length, stepped], [['Open diff', 'Open file', 'Mark as reviewed', 'Go to its first commentNo comments on it', 'Copy path'], 0, 'export.go']); // a row the file has no use for, off, why its second line (w127b)

      // Esc leaves the key to the app: back to the editor
      btn('export.go').focus();
      const esc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
      btn('export.go').dispatchEvent(esc);
      await sleep(200);
      check('Esc closes nothing in the pane and takes the keyboard to the editor', [inPane(), names().length, q('#cvList').contains(document.activeElement)], [0, 7, false]);

      // Space ticks reviewed
      btn('store.go').focus();
      CB.motion.reduced(false);
      key(btn('store.go'), ' ');
      await until(() => row('store.go').dataset.st === 'ok');
      CB.motion.reduced(null);
      {
        // MO-panes-10: the ticked file's glyph fades to the tick; the bar's segment fills on the sheet's
        // transition, on the size token, which reduced motion makes 0s
        const g = row('store.go').querySelector('.tp-cr > .pa-g'), seg = q('#viewChanges .pa-meta .tp-segi[data-st="ok"]');
        const rule = [...document.styleSheets].flatMap(x => { try { return [...x.cssRules]; } catch { return []; } }).find(r => r.selectorText === '.pa .tp-segi');
        check('a file ticked reviewed: its glyph fades in as the tick; its segment fills on the size token (0s under reduced motion)',
          [g.getAnimations().length >= 1, !!rule && /var\(--motion-size\)/.test(rule.style.transition), getComputedStyle(seg).transitionDuration.split(',')[0].trim()], [true, true, '0s']);
        g.getAnimations().forEach(a => a.finish());
      }
      check('Space ticks the file as reviewed: its glyph, the head, the bar and its repo', [row('store.go').dataset.st, head()[1], segs().filter(s => s === 'ok').length, repos()[0], chips()[1]], ['ok', '1 of 7 files reviewed', 2, ['api', '1 of 3'], ['To review', '5', 'false']]);
      check('the keyboard stays on the row', document.activeElement === btn('store.go'), true);

      // To review, and the Filter menu the chips fold into
      {
        // MO-panes-10: the files a chip keeps move to their new places, the ones it brings back come
        // in; the keyboard never stops on a box that is leaving. Slowed tokens hold it to see.
        const root = document.documentElement.style, slow = on => ['--motion-fast', '--motion-size'].forEach(k => (on ? root.setProperty(k, '4000ms') : root.removeProperty(k)));
        const busy = () => qa('#cvList .cvp-file:not(.mo-ghost)').filter(r => r.getAnimations().length).map(r => words(r.querySelector('.cvp-n')));
        const done = () => document.getAnimations().filter(a => a.effect && a.effect.target && a.effect.target.isConnected && a.effect.target.closest('#cvList')).forEach(a => a.finish());
        CB.motion.reduced(false);
        slow(true);
        chip('review').click();
        await until(() => names().length === 5);
        const moved = busy();
        done();
        chip('all').click();
        await until(() => names().length === 7);
        const came = busy();
        done();
        CB.motion.reduced(true);
        chip('review').click();
        await until(() => names().length === 5);
        const still = busy();
        slow(false);
        CB.motion.reduced(null);
        check('MO-panes-10: a chip\'s filter moves the files it keeps, brings back the others coming in; none under reduced motion',
          [moved.length > 0, came.length >= 2, still], [true, true, []]);
      }
      await until(() => names().length === 5);
      check('To review lists the files with changes left, and the arrows step through those', [names(), chips()[1][2], S.chgFilter, JSON.parse(localStorage.getItem('cb.changesChip.acme-12'))], [['README.md', 'export.go', 'app.js', 'ExportButton.tsx', 'notes.txt'], 'true', 'pending', 'review']);
      // the left slot's width is the app's to set (want.left, layoutSizes): an inline one is laid over at the
      // slots' next redraw (prs.js's follow, CB.rp.refresh), as the right one is below
      const leftWas = want.left, leftAt = w => { want.left = w; layoutSizes('left'); };
      leftAt(300);
      await sleep(300);
      { // W120b: the folded chip's words 0.4px too long for their box are cut, so the chip is its funnel and caret,
        // the words in its tooltip (fitFold: wbutil.overflows, not whole pixels)
        const fold = q('#viewChanges .pa-bar > .pa-fcm'), fl = fold.querySelector('.cvp-fl'), cvp = fl.closest('.cvp'), was = fl.getAttribute('style') || '';
        const look = async () => { cvp.setAttribute('data-tier', cvp.dataset.tier); await sleep(50); return [fold.classList.contains('cvp-cut'), fold.title]; };
        const need = needOf(fl);
        fl.style.flex = 'none';
        fl.style.width = `${need - 0.4}px`;
        const short = await look();
        fl.setAttribute('style', was);
        const back = await look();
        check('W120b: the folded filter\'s words 0.4px too long for their box go to its tooltip; whole again, they show', [short, back], [[true, 'Filter: To review'], [false, 'Filter']]);
      }
      check('under 320 the chips fold into one Filter menu', [qa('#viewChanges .pa-bar > .pa-fc:not(.pa-fcm)').filter(c => c.offsetParent).length, words(q('#viewChanges .pa-bar > .pa-fcm')), !!q('#viewChanges .pa-bar > .pa-fcm').offsetParent], [0, 'To review', true]);
      {
        // Z7-25: cut to its least, the folded chip of a filter picked keeps its funnel: never a bare caret
        leftAt(170);
        await sleep(300);
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
        const fold = q('#viewChanges .pa-bar > .pa-fcm'), icons = [...fold.querySelectorAll(':scope > svg')].map(i => Math.round(i.getBoundingClientRect().width));
        const fl = fold.querySelector('.cvp-fl'), flWhole = !fl.getClientRects().length || fl.scrollWidth <= fl.clientWidth + 1;
        check('narrow with To review picked, the folded filter still leads with its funnel; its words whole or gone to its tooltip, never "To…" (Z7-25)',
          [icons.length, icons[0] >= 10, fold.firstElementChild.tagName.toLowerCase(), flWhole, fl.getClientRects().length ? '' : fold.title.replace(/\d+$/, '')], [2, true, 'svg', true, fl.getClientRects().length ? '' : 'Filter: To review']);
        leftAt(300);
        await sleep(300);
      }
      q('#viewChanges .pa-bar > .pa-fcm').click();
      const folded = menu();
      const every = qa('#menu:not(.hidden) > div:not(.msep), .cb-menu [role="menuitem"]').find(el => words(el).includes('Every file'));
      if (every) every.click(); else closeMenus();
      await until(() => names().length === 7);
      check('the menu lists the three with their counts; Every file shows them all again', [folded.map(t => t.replace(/^✓\s*/, '')), names().length, S.chgFilter], [['Every file', 'To review5', 'Commented1'], 7, 'all']);
      leftAt(leftWas);
      btn('store.go').focus();
      key(btn('store.go'), ' ');
      await until(() => row('store.go').dataset.st === 'open');
      check('Space again clears the mark', [row('store.go').dataset.st, head()[1]], ['open', '0 of 7 files reviewed']);

      // going to the diff: Enter, a click, O, a double click
      btn('store.go').focus();
      key(btn('store.go'), 'Enter');
      await until(() => shownPath() === 'store.go', 30000);
      check('Enter opens the row\'s diff in the editor', [shownPath(), picked()], ['store.go', ['store.go']]);
      press('app.js');
      await until(() => shownPath() === 'app.js', 30000);
      check('one click on another row goes to its diff', [shownPath(), picked(), inPane()], ['app.js', ['app.js'], 0]);
      btn('store.go').focus();
      key(btn('store.go'), 'o');
      await until(() => shownPath() === 'store.go', 30000);
      check('O is Enter', [shownPath(), picked()], ['store.go', ['store.go']]);
      btn('store.go').focus();
      key(btn('store.go'), 'j');
      await until(() => shownPath() === 'app.js', 30000);
      check('J takes the diff along to the next file', [picked(), shownPath()], [['app.js'], 'app.js']);
      btn('app.js').dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
      await until(() => !q('#cvList').contains(document.activeElement), 10000);
      check('a double click opens the diff, takes the keyboard to it and keeps its tab open, as a double click on the tab does (one rule for every list that opens files)', [shownPath(), q('#cvList').contains(document.activeElement), reviewTabs()], ['app.js', false, ['kept']]);
      {
        // Z6-01: X ticks the change at the caret and lands on the next unreviewed file's first change.
        // A new file's starts on line 1, where the caret of a file just loaded sits already, so Monaco
        // says nothing of the landing: the steppers and the tick must still read that change, so X
        // ticks again. ExportButton.tsx is served here as a new file of 41 lines
        const inner = window.fetch, EB = SPACE + '/web/src/invoices/ExportButton.tsx', text = Array.from({ length: 41 }, (_, i) => `// line ${i + 1}`).join('\n') + '\n';
        const json = body => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
        window.fetch = async (url, opts) => {
          const u = new URL(String(url), 'http://workbench.test');
          if (u.searchParams.get('path') === EB && u.pathname === '/api/file') return json({ path: EB, content: text, writable: true, size: text.length, mtime: new Date().toISOString() });
          if (u.searchParams.get('path') === EB && u.pathname === '/api/file/base') return json({ path: EB, rel: 'web/src/invoices/ExportButton.tsx', repo: 'web', exists: false, content: '', commit: 'b'.repeat(40), short: 'b'.repeat(8), label: 'origin/main' });
          return inner(url, opts);
        };
        const app = S.chgStops.filter(st => /\/web\/app\.js$/.test(st.path)).map(st => st.key);
        setReviewed(app, true);
        press('store.go');
        await until(() => shownPath() === 'store.go', 30000);
        await until(() => q('#chgFilePos').textContent === '1/2', 15000);
        const rvOf = () => { const ed = CB.groups.activeEditor(); return ed ? CB.review.of(ed.getContainerDomNode()) : null; };
        await until(() => !!rvOf() && rvOf().differences().length > 0, 15000);
        toggleReviewed();
        await until(() => shownPath() === 'ExportButton.tsx', 30000);
        await until(() => !!rvOf() && rvOf().differences().length > 0, 15000);
        await until(() => q('#chgFilePos').textContent === '1/1', 15000);
        // whether a status bar refresh comes after the load is the page's timing; the landing itself
        // must say so: a landing on the change the caret is in already still refreshes the steppers
        q('#chgFilePos').textContent = 'stale';
        rvOf().goTo(0);
        check('X lands on the next file\'s first change: its place in the file and the tick are live, so X ticks again (Z6-01)', [shownPath(), q('#chgFilePos').textContent, /^change \d+ of/.test(words(q('#chgPos'))), q('#chgMark').disabled], ['ExportButton.tsx', '1/1', true, false]);
        setReviewed(S.chgStops.filter(st => /\/(api\/store\.go|web\/app\.js)$/.test(st.path)).map(st => st.key), false);
        window.fetch = inner;
      }

      // tabs
      qa('#viewChanges .tp-tab')[1].click();
      await until(() => names().length === 1);
      check('Uncommitted lists the changes against HEAD', [names(), tabs().map(t => t[2]), S.base, head()[0]], [['store.go'], ['false', 'true'], 'HEAD', 'me/ACME-12 vs HEAD']);
      btn('store.go').focus();
      key(btn('store.go'), ']');
      await until(() => names().length === 7);
      check('] steps to the other tab', [tabs().map(t => t[2]), S.base], [['true', 'false'], '']);

      // a repo's label folds it
      q('#cvList .cvp-repo[data-k="r:web"]').click();
      check('a click on a repo\'s label folds its files', [names(), q('#cvList .cvp-repo[data-k="r:web"]').getAttribute('aria-expanded'), words(q('#cvList .cvp-repo[data-k="r:web"] .cvp-folded'))], [['README.md', 'export.go', 'store.go'], 'false', '4 files folded']);
      q('#cvList .cvp-repo[data-k="r:web"]').click();
      check('and unfolds them', names().length, 7);
      {
        const head = () => q('#cvList .cvp-repo[data-k="r:web"]');
        head().focus();
        head().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
        const folded = [head().tabIndex, head().getAttribute('aria-expanded'), document.activeElement === head()];
        head().dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }));
        check('the keyboard reaches a repo\'s label too: Tab stops on it, Enter folds it, Space unfolds it, the focus stays', [folded, head().getAttribute('aria-expanded'), names().length], [[0, 'false', true], 'true', 7]);
      }

      // the two menus
      q('#viewChanges [data-pa="cv-head"]').click();
      const headMenu = menu();
      closeMenus();
      q('#lpHead [data-act="menu"]').click();
      const slotMenu = menu(), edges = textEdges();
      closeMenus();
      check('T2-B: the slot head\'s ⋯ starts every row\'s words at one left edge, its layout items with the pane\'s', [edges.length, slotMenu.some(t => /^Move to/.test(t)), slotMenu.includes('Refresh')], [1, true, true]);
      check('the head\'s menu picks the base; the slot head\'s ⋯ holds Refresh, the folds and Pull above the layout\'s items', [headMenu, ['Refresh', 'Expand all', 'Collapse all', 'Pull in latest main…'].map(t => slotMenu.includes(t)), slotMenu.some(t => /^Move to/.test(t))],
        [['Compare with another branch…'], [true, true, true, true], true]);

      // Pull
      q('#tbPull').click();
      await until(() => !!q('.modal'), 5000);
      check('the top bar\'s Pull opens Pull in latest main', !!q('.modal'), true);
      key(document.activeElement || document.body, 'Escape');
      await until(() => !q('.modal'), 3000);
      for (const m of qa('.modal, .modal-scrim')) m.remove();

      // A2-71: in the list tier the files start right under the head, two rows and the thin bar
      {
        const top = q('#cvPane').getBoundingClientRect().top, y = sel => Math.round(q(sel).getBoundingClientRect().top - top);
        check('A2-71: in the left slot the list starts at most 76px under the pane\'s top: the branch line, the tabs row and the thin bar',
          [q('#cvPane').dataset.tier, y('#cvPane .cvp-row'), y('#cvList .cvp-grp') <= 76, y('#cvList .cvp-file') - y('#cvList .cvp-grp')], ['narrow', 32, true, 26]);
      }

      // the Pull in latest main dialog of eight repos, four behind and four up to date: the one dialog
      // layout, its footer as Send round's with nothing under the buttons; a card per repo, its line a
      // sentence, one layout for all (w132f): one up to date has its choices off, saying why; the
      // branch once, in the subtitle; the note in plain words, the command in its tooltip
      {
        const foot = sel => { const m = q(sel), ft = m.querySelector('.row-btns'), mr = m.getBoundingClientRect(), fr = ft.getBoundingClientRect(), br = ft.querySelector('.btn.ok, [data-wm="action"]').getBoundingClientRect();
          return { h: fr.height, below: mr.bottom - fr.bottom, btnBelow: fr.bottom - br.bottom }; };
        CB.changes.submitDialog(SPACE);
        await until(() => !!q('.modal.wm .row-btns [data-wm="action"]'), 5000);
        const ref = foot('.modal.wm');
        q('.modal.wm .btn.cancel').click();
        await until(() => !q('.modal'), 3000);
        const rep = (name, behind, files, branch = 'me/ACME-12') => ({ name, branch, ahead: 0, behind, uncommitted: Array.from({ length: files }, (_, i) => `${name}/f${i}.go`), offers: [{ strategy: 'update' }, { strategy: 'skip' }], default: behind ? 'update' : 'skip' });
        const eight = [rep('api', 10, 6), rep('cli', 4, 2), rep('docs', 7, 1), rep('infra', 3, 0), rep('sdk', 0, 2), rep('site', 0, 0), rep('web', 0, 5), rep('worker', 0, 1)];
        CHG.pull = { title: 'Export invoices as CSV', repos: eight };
        CB.pullMain.open(SPACE);
        await until(() => qa('.pm-dialog .pm-row').length > 0 && !!q('.pm-dialog.wm .row-btns [data-wm="action"]'), 5000);
        const pm = foot('.pm-dialog'), note = q('.pm-dialog .pm-note');
        const card = n => qa('.pm-dialog .pm-row').find(r => words(r.querySelector('.pm-name')) === n);
        const off = n => [...card(n).querySelectorAll('.pm-seg input')].map(i => i.disabled), tips = n => [...new Set([...card(n).querySelectorAll('.pm-seg label')].map(l => l.title))];
        check('Pull in latest main: its footer measures as Send round\'s within 1px, with nothing under the buttons',
          [Math.abs(pm.h - ref.h) <= 1, Math.abs(pm.below - ref.below) <= 1, pm.below <= 1, Math.abs(pm.btnBelow - ref.btnBelow) <= 1], [true, true, true, true]);
        check('Pull in latest main, w132f: a card per repo, its line a sentence; one up to date is the same card, its choices off with why, on Skip',
          [qa('.pm-dialog .pm-row .pm-name').map(words), words(qa('.pm-dialog .pm-line')[0]), qa('.pm-dialog .pm-seg').length, off('api'), off('sdk'), tips('sdk'), words(card('sdk').querySelector('.pm-line')), !!q('.pm-dialog .pm-fresh')],
          [['api', 'cli', 'docs', 'infra', 'sdk', 'site', 'web', 'worker'], 'Moves the branch to origin/main (10 behind), keeps 6 uncommitted files, resolves any conflicts and commits nothing.', 8,
            [false, false], [true, true], ['Already up to date with origin/main: nothing to pull in'], 'Already up to date.', false]);
        check('Pull in latest main: the branch every repo shares shows once, in the subtitle, and on no card',
          [words(q('.pm-dialog .wm-sub')), qa('.pm-dialog .pm-branch').length], ['ACME-12 · me/ACME-12 · Export invoices as CSV', 0]);
        check('Pull in latest main: the note says in plain words what happens; the command is only in its tooltip',
          [words(note), /^Types \/\S+ ACME-12 api=update cli=update docs=update infra=update sdk=skip site=skip web=skip worker=skip into /.test(note.title)],
          ["ACME-12's agent pulls in main for api, cli, docs and infra, resolves any conflicts by the plan and hand-off, and runs the quick checks before any push.", true]);
        q('.pm-dialog .btn.cancel').click();
        await until(() => !q('.modal'), 3000);
        CHG.pull = { repos: [rep('api', 10, 6), rep('web', 2, 0, 'me/ACME-12-web')] };
        CB.pullMain.open(SPACE);
        await until(() => qa('.pm-dialog .pm-row').length === 2, 5000);
        check('Pull in latest main: repos on different branches name each card\'s, and the subtitle none',
          [qa('.pm-dialog .pm-branch').map(words), words(q('.pm-dialog .wm-sub')).includes('me/ACME-12'), !!q('.pm-dialog .pm-fresh')], [['me/ACME-12', 'me/ACME-12-web'], false, false]);
        q('.pm-dialog .btn.cancel').click();
        await until(() => !q('.modal'), 3000);
        CHG.pull = null;
      }

      // nothing past the pane's edge: the left slot, then moved right, maximized, docked bottom
      const fits = [];
      for (const w of [260, 320]) { leftAt(w); await sleep(300); fits.push(spill()); }
      {
        const rowsOf = w => { leftAt(w); q('#sidebar').offsetWidth; return new Set(['.cvp-top', '.cvp-tabs', '.cvp-bar'].map(x => Math.round(q('#viewChanges ' + x).getBoundingClientRect().top))).size; };
        const cutOf = x => { const el = q('#viewChanges .tp-head ' + x); return el.scrollWidth > el.clientWidth + 1; };
        const two = [260, 320].map(rowsOf);
        leftAt(260);
        const branch = b => { for (const r of CHG.all.repos) r.branch = b; q('#lpHead [data-act="menu"]').click(); qa('#menu:not(.hidden) > div, .cb-menu [role="menuitem"]').find(m => words(m) === 'Refresh').click(); closeMenus(); };
        branch('devuser/ACME-12-a-long-branch-name');
        await until(() => (q('#viewChanges .cvp-bn').dataset.whole || '') === 'devuser/ACME-12-a-long-branch-name', 5000);
        const bn = q('#viewChanges .cvp-bn');
        check('in the left slot the head is two rows before the list (the branch; the tabs and the toolbar), the progress said by the bar and its tooltip; narrow, the branch is cut before its key, its base whole',
          [two, q('#cvPane').dataset.tier, getComputedStyle(q('#viewChanges .tp-head .cv-sum')).display, q('#viewChanges .cvp-vis .pa-meta').title, words(bn).includes('ACME-12'), words(bn).includes('…'), bn.scrollWidth <= bn.clientWidth, cutOf('.cvp-base'), words(q('#viewChanges .cvp-base'))],
          [[2, 2], 'narrow', 'none', '0 of 7 files reviewed · 7 changes', true, true, true, false, 'origin/main']);
        { // W120b: a branch 0.4px too long for its box is cut, and each cut tried is cut again until its letters end
          // inside the box, at every sub-pixel place and width (cutBn: wbutil.overflows, not whole pixels)
          const top = q('#viewChanges .cvp-top'), was = bn.getAttribute('style') || '', whole = bn.dataset.whole, bad = [];
          bn.textContent = whole;
          bn.style.flex = 'none';
          const need = needOf(bn);
          // 0.4px short at each tenth of a pixel it may start at (where whole pixels read it as fitting), then
          // narrower by steps that land a cut tried on each side of a whole pixel
          const tries = [...Array(10)].map((_, i) => [need - 0.4, i / 10]).concat([...Array(23)].map((_, k) => [need - 0.4 - 0.37 * (k + 1), ((k + 1) * 0.13) % 1]));
          let nudge = 0;
          for (const [w, at] of tries) {
            bn.style.width = `${w}px`;
            bn.style.marginLeft = `${at}px`;
            top.style.paddingRight = `${(nudge = 1 - nudge)}px`; // its head's width changed: fitBranch runs
            await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
            if (bn.textContent === whole || !fitsIn(bn)) bad.push(`${w.toFixed(2)}px +${at.toFixed(2)}: ${bn.textContent}`);
          }
          bn.setAttribute('style', was);
          top.style.paddingRight = '';
          check('W120b: the branch 0.4px too long for its box, and narrower, is cut, its letters ending inside its box at every sub-pixel place', bad, []);
        }
        { // W122c: from the narrowest left slot (a 412px window's sidebar) up, the branch is whole, or cut only
          // where its words end keeping its key while that fits, or, where not even its first word fits, its icon
          // alone named by the branch, or, where that icon does not fit beside the base either (Pull's count of
          // two figures), named but not drawn; its words never pass their box, nor " vs <base>" the head's key
          const whole = bn.dataset.whole, at = whole.lastIndexOf('/'), start = whole.slice(0, at), tail = whole.slice(at);
          const ends = t => [...t].map((c, i) => i).filter(i => i > 0 && /[/_\-+@.]/.test(t[i]) && !/[/_\-+@.]/.test(t[i - 1]));
          // W122d: a cut of the last part never ends inside the ticket key it starts with ("…/ACME…")
          const keyLen = (/^\/[A-Z][A-Z0-9]+-[0-9]+/.exec(tail) || [''])[0].length;
          const forms = new Set([whole, `…${tail}`, ...ends(start).map(i => `${start.slice(0, i)}…${tail}`), ...ends(tail).filter(i => i >= keyLen).map(i => `…${tail.slice(0, i)}…`)]);
          const top = q('#viewChanges .cvp-top'), seen = new Set(), bad = [];
          const vis = el => !!el && getComputedStyle(el).display !== 'none' && el.getBoundingClientRect().width > 0;
          for (let w = 160; w <= 340; w += 3) {
            leftAt(w);
            await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
            const b = q('#viewChanges .cvp-bn'), bi = q('#viewChanges .cvp-bi'), how = top.dataset.bn || '', icon = !!how;
            const good = icon ? !vis(b) && (how === 'icon' ? vis(bi) : how === 'none' && bi.getBoundingClientRect().width <= 1 && getComputedStyle(bi).position === 'absolute')
                && bi.getAttribute('role') === 'img' && bi.getAttribute('aria-label') === whole && q('#viewChanges .tp-key').title.includes(whole)
              : vis(b) && forms.has(b.textContent) && !wbutil.overflows(b) && bi.getAttribute('aria-hidden') === 'true' && !bi.hasAttribute('aria-label');
            if (!good || wbutil.overflows(q('#viewChanges .cvp-key'))) bad.push(`${w}px: ${icon ? `(${how})` : b.textContent}${wbutil.overflows(b) ? ' past its box' : ''}${wbutil.overflows(q('#viewChanges .cvp-key')) ? ', its key past the head' : ''}`);
            seen.add(icon ? how : b.textContent === whole ? 'whole' : b.textContent.startsWith('…/ACME-12-') ? 'key' : b.textContent.startsWith('…') ? 'words' : 'start');
          }
          leftAt(160);
          await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
          check('W122c: from the narrowest left slot to 340px the branch is whole words keeping its key while it fits, else its icon alone named by the branch, else named only, nothing past its box',
            [bad, [...seen].filter(x => x === 'icon' || x === 'none' || x === 'key').sort(), top.dataset.bn], [[], ['icon', 'key', 'none'], 'none']);
          leftAt(260);
          await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
          check('W122c: wider again, the branch has its words back and its icon is no name of its own', [top.hasAttribute('data-bn'), vis(q('#viewChanges .cvp-bn')), q('#viewChanges .cvp-bi').getAttribute('aria-hidden')], [false, true, 'true']);
        }
        { // W122d (o-home's walk): the walk's branch, its key PROJ-12 then many words, from the narrowest left slot to
          // 360px by 2px: the cut keeps the key whole ("…/PROJ-12…") or the branch is its icon, never "…/PROJ…"
          const WALK = 'me/PROJ-12-stream-the-invoice-export-rows-by-cursor', was = q('#viewChanges .cvp-bn').dataset.whole, top = q('#viewChanges .cvp-top');
          branch(WALK);
          await until(() => (q('#viewChanges .cvp-bn').dataset.whole || '') === WALK, 5000);
          const tail = WALK.slice(WALK.lastIndexOf('/')), bad = [], seen = new Set();
          for (let w = 160; w <= 360; w += 2) {
            leftAt(w);
            await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
            const b = q('#viewChanges .cvp-bn'), how = top.dataset.bn || '', t = how ? '' : b.textContent;
            const ok = how ? ['icon', 'none'].includes(how) : t === WALK || t.endsWith(tail) || (t.startsWith('…/PROJ-12') && t.endsWith('…') && /^…\/PROJ-12(-[a-z]+)*…$/.test(t));
            if (!ok || wbutil.overflows(b) || wbutil.overflows(q('#viewChanges .cvp-key'))) bad.push(`${w}px: ${how ? `(${how})` : t}`);
            seen.add(how || (t.startsWith('…/PROJ-12…') ? 'key' : t.startsWith('…/PROJ-12-') ? 'words' : 'other'));
          }
          check('W122d: the walk\'s branch from the narrowest left slot to 360px keeps its key PROJ-12 whole or is its icon, never "…/PROJ…", nothing past its box',
            [bad, ['icon', 'key', 'words'].filter(x => seen.has(x))], [[], ['icon', 'key', 'words']]);
          leftAt(260);
          branch(was);
          await until(() => (q('#viewChanges .cvp-bn').dataset.whole || '') === was, 5000);
        }
        { // W122c2: a base longer than origin/main at the narrowest: the branch gives way first, then the base is cut by
          // whole words keeping its last part ("origin/…/x", "…/x", "…/x-first…"), and where none of those fits
          // " vs <base>" is named but not drawn; the head's button is named whole while the base is cut; nothing
          // passes its box
          const LONG = 'origin/release/2026-12-hotfix', bnWhole = q('#viewChanges .cvp-bn').dataset.whole, top = q('#viewChanges .cvp-top');
          const rebase = b => { CHG.all.base = b; for (const r of CHG.all.repos) r.base = b; branch(bnWhole); };
          rebase(LONG);
          await until(() => (q('#viewChanges .cvp-base').dataset.whole || q('#viewChanges .cvp-base').textContent) === LONG, 5000);
          const at = LONG.lastIndexOf('/'), head = LONG.slice(0, at), tail = LONG.slice(at);
          const ends = t => [...t].map((c, i) => i).filter(i => i > 0 && /[/_\-+@.]/.test(t[i]) && !/[/_\-+@.]/.test(t[i - 1]));
          const forms = new Set([LONG, `…${tail}`, ...[...head].map((c, i) => i).filter(i => head[i] === '/').map(i => `${head.slice(0, i)}/…${tail}`), ...ends(tail).map(i => `…${tail.slice(0, i)}…`)]);
          const vis = el => !!el && getComputedStyle(el).display !== 'none' && el.getBoundingClientRect().width > 1;
          const bad = [], seen = new Set();
          const look = label => {
            const b = q('#viewChanges .cvp-base'), key = q('#viewChanges .cvp-key'), btn = q('#viewChanges .tp-key'), how = top.dataset.base || '';
            const named = btn.getAttribute('aria-label') === `${bnWhole} vs ${LONG}` && btn.title.includes(LONG);
            const good = !how ? b.textContent === LONG && vis(b) && !btn.hasAttribute('aria-label')
              : top.dataset.bn === 'none' && named && (how === 'cut' ? vis(b) && forms.has(b.textContent) && b.textContent !== LONG : how === 'none' && !vis(b) && !vis(q('#viewChanges .cvp-vs')) && b.textContent === LONG);
            if (!good || wbutil.overflows(key) || wbutil.overflows(btn)) bad.push(`${label}: ${how || 'whole'} ${b.textContent} (branch ${top.dataset.bn || 'words'})${wbutil.overflows(key) ? ', its key past the head' : ''}`);
            seen.add(how === 'cut' ? (b.textContent.startsWith('origin/') ? 'lead' : b.textContent.endsWith(tail) ? 'tail' : 'words') : how || 'whole');
          };
          for (let w = 160; w <= 340; w += 3) {
            leftAt(w);
            await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
            look(`${w}px`);
          }
          leftAt(160);
          for (let pad = 0; pad <= 90; pad += 6) {
            top.style.paddingRight = `${pad}px`;
            await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
            look(`160px less ${pad}px`);
          }
          top.style.paddingRight = '';
          check('W122c2: a long base at the narrowest is cut by whole words keeping its last part once the branch is gone, else named only, nothing past its box',
            [bad, ['whole', 'lead', 'tail', 'words', 'none'].filter(x => seen.has(x))], [[], ['whole', 'lead', 'tail', 'words', 'none']]);
          leftAt(260);
          rebase('origin/main');
          await until(() => q('#viewChanges .cvp-base').textContent === 'origin/main' && (q('#viewChanges .cvp-base').dataset.whole || 'origin/main') === 'origin/main', 5000);
          check('W122c2: origin/main again, the base is whole and the head\'s button named by its words', [top.dataset.base || '', q('#viewChanges .tp-key').hasAttribute('aria-label')], ['', false]);
        }
        branch('me/ACME-12');
        await until(() => words(q('#viewChanges .cvp-bn')) === 'me/ACME-12', 5000);
      }
      leftAt(260);
      press('ExportButton.tsx');
      await until(() => picked()[0] === 'ExportButton.tsx' && shownPath() === 'ExportButton.tsx', 30000);
      fits.push(spill());
      check('in the left slot at 260 and 320, and with a row picked at 260, nothing runs past the pane', fits, [[260, [], []], [320, [], []], [260, [], []]]);
      leftAt(leftWas);
      CB.dock.move('changes', 'right');
      // the left slot Changes left stays shut (Z6-10): Files keeps it open, as before, so the right slot has the width asked
      CB.panes.show('project');
      await sleep(300);
      CB.panes.show('changes');
      await until(() => !!q('#rpanel #cvPane') && !!q('#cvPane').offsetParent);
      // pa-scale (D43): the pane's tier from its own size
      const paneEl = q('#cvPane'), shownEl = el => !!el && getComputedStyle(el).display !== 'none' && el.getBoundingClientRect().width > 0;
      const tierIs = () => [paneEl.dataset.tier, paneutil.tierOf(paneEl.getBoundingClientRect().width, paneEl.getBoundingClientRect().height)];
      const resized = async () => { dispatchEvent(new Event('resize')); await sleep(400); };
      const settled = () => sleep(500); // a width set by hand: a window resize would put the slot's kept width back, and a headless page delivers no ResizeObserver, so data-tier is asserted where a resize is sent
      const moved = [];
      // a layout pass may put the slot's kept width back once: the width is set until the pane has it
      const widthOf = async w => { for (let i = 0; i < 6; i++) { setRightWidth(w); await settled(); if (Math.round(paneEl.getBoundingClientRect().width) === w) break; } };
      await widthOf(380); moved.push(spill());
      check('narrow (380): the list alone, no detail in place or beside it, the row meta in its tooltip only, the visual one line',
        [tierIs(), inPane(), paneEl.dataset.cols, qa('#cvList .cvp-file .pa-meta-x').filter(shownEl).length, /\+\d/.test(row('ExportButton.tsx').querySelector('.tp-cr').title), Math.round(q('#cvPane .pa-vis').getBoundingClientRect().height) <= 30],
        [['narrow', 'narrow'], 0, '', 0, true, true]);
      await widthOf(520); moved.push(spill());
      const medW = Math.round(paneEl.getBoundingClientRect().width);
      check('medium (520, the widest this page\'s right slot keeps): the same list, the rows with their size and folder, nothing off the edge',
        [medW, tierIs()[1], inPane(), qa('#cvList .cvp-file .pa-stat').filter(shownEl).length > 0, qa('#cvList .cvp-file .cvp-d').filter(shownEl).length > 0, spill().slice(1)],
        [520, 'medium', 0, true, true, [[], []]]);
      check('moved to the right slot it shows there, the slot naming it, at 380 and 520 with nothing past its edge', [getComputedStyle(q('#viewChanges .cv-head')).display, moved], ['none', [[380, [], []], [520, [], []]]]);
      press('ExportButton.tsx');
      await until(() => shownPath() === 'ExportButton.tsx', 30000);
      setMax('right', true);
      await resized();
      const maxed = spill(), lr = q('#cvPane .pa-list').getBoundingClientRect(), pr0 = paneEl.getBoundingClientRect();
      const th = () => qa('#cvList .cvp-th > span'), cellsOf = name => ['.cvp-tc', '.cvp-tm', '.cvp-tr', '.cvp-tfd'].map(c => row(name).querySelector(c));
      const lined = th().slice(1).map((h, i) => Math.abs(h.getBoundingClientRect().left - cellsOf('store.go')[i].getBoundingClientRect().left) < 1.5);
      check('wide (maximized): the list is a table across the whole pane under a header line, no detail or context column, nothing off the edge',
        [tierIs(), paneEl.dataset.cols, inPane(), Math.round(lr.width) === Math.round(pr0.width), th().map(words), lined, maxed.slice(1)],
        [['wide', 'wide'], 'table', 0, true, ['File', 'Change', '', 'Review', 'Folder'], [true, true, true, true], [[], []]]);
      {
        // TB4: left to right, the change bar beside the File column, which is as wide as its longest
        // name (200px at least); the folder last, dim, its start cut and the file's end of it kept
        const tx = n => row(n).querySelector('.tp-tx').getBoundingClientRect(), longest = qa('#cvList .cvp-file .cvp-n').reduce((a, el) => (el.getBoundingClientRect().width > a.getBoundingClientRect().width ? el : a));
        const name = words(longest), gap = cellsOf(name)[0].getBoundingClientRect().left - tx(name).right, fd = row('ExportButton.tsx').querySelector('.cvp-tfd');
        check('maximized, the change bar starts beside the file\'s name; the File column is its longest name, at least 200; the folder is the last cell, dim',
          [gap <= 16, getComputedStyle(paneEl).getPropertyValue('--cv-name').trim(), Math.round(tx(name).width), words(fd), fd.getBoundingClientRect().left > cellsOf(name)[2].getBoundingClientRect().right - 1, getComputedStyle(fd).color === getComputedStyle(row('ExportButton.tsx').querySelector('.cvp-n')).color],
          [true, '200px', 200, 'src/invoices', true, false]);
      }
      const bars = n => Math.round(row(n).querySelector('.cvp-tc .pa-diff').getBoundingClientRect().width);
      check('a table line is the file (letter, name, folder), its change bar scaled to the largest with its numbers, its comments and its review in words; no Commit column (no commit data by file)',
        [words(row('ExportButton.tsx').querySelector('.cvp-l')), shownEl(row('ExportButton.tsx').querySelector('.cvp-tfd')), words(row('export.go').querySelector('.cvp-tc .pa-stat')), bars('export.go') > bars('ExportButton.tsx') && bars('ExportButton.tsx') > bars('notes.txt'), bars('export.go'),
          words(row('store.go').querySelector('.cvp-tm .pa-cmt')), words(row('ExportButton.tsx').querySelector('.cvp-tr')), !row('old.ts').querySelector('.cvp-tc .pa-diff'), th().map(words).includes('Commit')],
        ['A', true, '+96', true, 120, '2', 'in the editor', true, false]);
      check('wide, the visual is a band on top: the reviewed outcome bar with its label line, and the size by repo',
        [qa('#cvPane .pa-vis .cvp-vb > .pa-h').map(words), !!q('#cvPane .pa-vis .pa-tally .pa-stack'), words(q('#cvPane .pa-vis .pa-lbl')).includes('to review'), qa('#cvPane .pa-vis .cvp-vr .cvp-vn').map(words), q('#cvPane .pa-vis').getBoundingClientRect().bottom <= lr.top + 1],
        [['Reviewed', 'Size by repo'], true, true, ['api', 'web'], true]);
      {
        const storeKeys = S.chgStops.filter(st => /\/api\/store\.go$/.test(st.path)).map(st => st.key);
        setReviewed(storeKeys, true);
        await until(() => row('store.go').dataset.st === 'ok');
        const apiTip = q('#cvList .cvp-repo[data-k="r:api"]').title.split('\n');
        check('maximized, the files reviewed are said once: the band, the repo heads in files (their tooltips too) and a row\'s tick; no head sentence, no word on a row reviewed whole (Z6-15)',
          [getComputedStyle(q('#viewChanges .tp-head .cv-sum')).display, words(row('store.go').querySelector('.cvp-tr')), apiTip.includes('1 of 3 files reviewed'), apiTip.some(l => /changes? reviewed/.test(l))], ['none', '', true, false]);
        setReviewed(storeKeys, false);
        await until(() => row('store.go').dataset.st !== 'ok');
      }
      btn('ExportButton.tsx').focus();
      key(btn('ExportButton.tsx'), 'k');
      await until(() => shownPath() === 'app.js', 30000);
      await until(() => words(row('app.js').querySelector('.cvp-tr')) === 'in the editor', 5000);
      check('wide, J and K move the picked row and the diff follows behind the pane, which stays maximized', [picked(), shownPath(), words(row('app.js').querySelector('.cvp-tr')), words(row('ExportButton.tsx').querySelector('.cvp-tr')), CB.panes.maximized('right'), words(document.activeElement.closest('.pa-row').querySelector('.cvp-n'))],
        [['app.js'], 'app.js', 'in the editor', '', true, 'app.js']);
      // BX-02: the column's words are the review of a file part reviewed (2 of 5 changes) or the file the diff
      // viewer shows (in the editor): its head says Review, not Reviewed, which no row says
      check('BX-02: with only "in the editor" in it, the column is headed Review, and no row says reviewed',
        [words(q('#cvList .cvp-th .cvp-tr')), qa('#cvList .cvp-file .cvp-tr').map(words).filter(Boolean), paneEl.hasAttribute('data-reviewed')], ['Review', ['in the editor'], true]);
      {
        // TB4: no Review column while no row has a word for it
        const appPath = row('app.js').dataset.path, reviewedShown = () => qa('#cvList .cvp-th .cvp-tr, #cvList .cvp-file .cvp-tr').filter(el => getComputedStyle(el).display !== 'none').length;
        CB.emit('active', { kind: 'terminal' });
        await until(() => !paneEl.hasAttribute('data-reviewed'), 3000);
        const before = reviewedShown();
        key(btn('notes.txt'), ' ');
        await until(() => row('notes.txt').dataset.st === 'ok', 3000);
        check('no Review column while no row has a word for it: a file reviewed whole says so by its tick alone (Z6-15)', [before, reviewedShown(), words(row('notes.txt').querySelector('.cvp-tr')), row('notes.txt').dataset.st], [0, 0, '', 'ok']);
        key(btn('notes.txt'), ' ');
        CB.emit('active', { kind: 'review', path: appPath });
        await until(() => words(row('app.js').querySelector('.cvp-tr')) === 'in the editor', 5000);
      }
      // short: the pane wide and under 420 high, as docked bottom in a wide window
      paneEl.style.flex = 'none'; paneEl.style.height = '300px';
      await resized();
      const grp = qa('#cvList .cvp-grp').map(g => g.getBoundingClientRect()), shortTier = tierIs(), shortSpill = spill();
      check('short (760 wide and up, under 420 high): the repos are columns side by side, one each, the rows as in the list, no detail column, nothing off the edge',
        [shortTier, paneEl.dataset.cols, grp.length, grp[1].left >= grp[0].right - 1, Math.abs(grp[1].top - grp[0].top) < 2, qa('#cvList .cvp-th').length, inPane(), shownEl(row('store.go').querySelector('.pa-stat')), shortSpill.slice(1)],
        [['short', 'short'], 'repos', 2, true, true, 0, 0, true, [[], []]]);
      const topOf = el => Math.round(el.getBoundingClientRect().top + el.getBoundingClientRect().height / 2);
      check('short: the branch, the tabs and the toolbar are one line, and the count is left to the progress line',
        [Math.abs(topOf(q('#cvPane .cvp-top .tp-key')) - topOf(q('#cvPane .tp-tab'))) < 6, Math.abs(topOf(q('#cvPane .tp-tab')) - topOf(q('#cvPane .cvp-bar'))) < 6, q('#cvPane .cvp-hd').getBoundingClientRect().height <= 40, shownEl(q('#cvPane .cv-sum')), shownEl(q('#cvPane .cvp-vis .tp-seg'))],
        [true, true, true, false, true]);
      paneEl.style.flex = ''; paneEl.style.height = '';
      await resized();
      btn('store.go').focus();
      key(btn('store.go'), 'Enter');
      await until(() => shownPath() === 'store.go' && !CB.panes.maximized('right'), 30000);
      await resized();
      check('Enter while maximized opens the diff and puts the pane back in its slot', [shownPath(), CB.panes.maximized('right'), tierIs()[1] !== 'wide', paneEl.dataset.cols, qa('#cvList .cvp-th').length], ['store.go', false, true, '', 0]);
      setMax('right', true);
      await resized();
      press('README.md');
      await until(() => shownPath() === 'README.md' && !CB.panes.maximized('right'), 30000);
      check('a click while maximized does the same', [shownPath(), CB.panes.maximized('right')], ['README.md', false]);
      await resized();
      check('the collapsed line is the review\'s progress, which the strip icon\'s tooltip reads', [/^\d+ of \d+ reviewed$/.test(CB.pane.summaryOf('changes')), CB.pane.summaryOf('changes') === head()[1].replace(/ files? /, ' ')], [true, true]);
      CB.dock.move('changes', 'bottom');
      await sleep(300);
      CB.panes.show('changes');
      await until(() => !!q('#bpanel #cvPane') && !!q('#cvPane').offsetParent);
      await resized();
      const bottom = spill(), bt = tierIs(), bg = qa('#cvList .cvp-grp').map(g => g.getBoundingClientRect());
      check(`docked bottom (here ${bt[0]}, ${bottom[0]} wide; maximized was ${maxed[0]}) the tier is the pane's own: a column per repo from 760 wide, else the one list; no detail either way; nothing past the pane`,
        [bt[0] === bt[1], inPane(), bt[0] === 'short' ? bg[1].left >= bg[0].right - 1 : bg[1].top >= bg[0].bottom - 1, bottom.slice(1)],
        [true, 0, true, [[], []]]);
      check('docked bottom, no file name is cut beside free space', wide.cut(q('#cvPane')), []);
      q('#bpanel').style.width = '';
      CB.dock.reset();
      await sleep(300);
      CB.views.show('changes');
      await until(() => !!q('#sidebar #cvPane') && files().length === 7);

      // empty, loading, error
      CHG.mode = 'empty';
      await loadChanges();
      await until(() => !!q('#cvList .pa-empty'));
      check('with no changes the list teaches what comes here', [words(q('#cvList .pa-empty .eh')), qa('#cvList .pa-empty .tr').length, segs().length, head()[1]], ['No changes against origin/main', 3, 0, '']);
      // a read still out from the last step would land inside the hold and draw the list, not the skeleton
      await until(() => !changesOut());
      CHG.mode = 'ok';
      CHG.hold = true;
      setChanges(null);
      // the one loading contract: nothing at first, so a fast answer never flashes, then skeleton rows.
      // setChanges marks the pane, drawn on the next frame: draw it, so the read is of the load's drawing
      CB.draws.flush();
      const atFirst = [qa('#cvList .pa-sk').length, !!q('#cvList .pa-empty')];
      await sleep(paneutil.LOADING_AFTER + 120);
      check('a first load shows nothing at first, then skeleton rows', [atFirst, qa('#cvList .pa-sk').length > 0, (q('#cvList .pa-sks') || { getAttribute: () => '' }).getAttribute('aria-busy')], [[0, false], true, 'true']);
      const first = loadChanges();
      await sleep(paneutil.WAIT.still - paneutil.LOADING_AFTER);
      check('held past 3s it says Still loading… once, under the skeleton, and no empty words', [qa('#cvList .pa-still').map(e => e.firstChild.textContent), qa('#cvList .pa-sk').length > 0, qa('#cvList .pa-empty').length], [['Still loading…'], true, 0]);
      CHG.release();
      await first;
      await until(() => files().length === 7);
      check('the answer replaces it: no skeleton, no Still loading…', [qa('#cvList .pa-sk').length, qa('#cvList .pa-still').length], [0, 0]);
      CHG.hold = true;
      dispatchEvent(new Event('focus'));
      await sleep(100);
      check('a later load keeps the list under the refresh hairline', [q('#cvPane').hasAttribute('data-busy'), files().length], [true, 7]);
      CHG.release();
      await until(() => !q('#cvPane').hasAttribute('data-busy'));
      check('which goes once the changes are read', q('#cvPane').hasAttribute('data-busy'), false);

      REVIEW.round = 2;
      REVIEW.rounds = [{ n: 1, verdict: 'changes', submitted: new Date(Date.now() - 3600e3).toISOString(), summary: '', comments: ['s40'], snapshots: { api: 'a'.repeat(40) }, delivered: 'typed', deliveredAt: new Date().toISOString() }];
      await CB.reviews.load(SPACE, { maxAge: 0 });
      q('#viewChanges [data-pa="cv-head"]').click();
      const withRounds = menu();
      closeMenus();
      check('with a round\'s snapshot the head\'s menu offers the diff of rounds', [withRounds.some(t => t.includes('Working changes')), withRounds.some(t => t.includes('Round 1'))], [true, true]);
      CHG.mode = 'rderr';
      CB.roundView.set(SPACE, { from: 0, to: 1 });
      await until(() => !!q('#viewChanges .pa-err'));
      check('a round that cannot be read says so in the error line, with Try again, under the notice naming it', [words(q('#viewChanges .pa-err b')), words(q('#viewChanges .pa-err .why')), words(q('#viewChanges .pa-err .tp-btn')), words(q('#viewChanges .cvp-back .tp-btn')), head()[0]],
        ['Cannot read Round 1 vs the base', 'git: bad object a1b2c3', 'Try again', '‹ Back to working changes', 'Round 1 vs Base']);
      CHG.mode = 'ok';
      ROUNDS.merged = { base: 'origin/main', files: 6, commits: 2 };
      q('#viewChanges .pa-err [data-pa="cv-retry"]').click();
      await until(() => names().length === 2);
      check('Try again reads it: the round\'s files, their sizes as the server counted them', [names(), qa('#cvList .cvp-file .pa-stat').map(words), !!q('#viewChanges .pa-err'), words(q('#viewChanges .cv-sum'))], [['backoff.go', 'store.go'], ['+1', '+2 −1'], false, '2 files · +3 −1']);
      {
        // the base that came in between the rounds is said above the list, as Rounds says it
        await until(() => !!q('#viewChanges .cvp-merged'), 5000);
        const m = q('#viewChanges .cvp-merged');
        check('a diff of rounds says the base merged in between above its list', [words(m), !!(m.compareDocumentPosition(q('#cvList')) & Node.DOCUMENT_POSITION_FOLLOWING)], ['origin/main was merged in between · 6 files not shown', true]);
        delete ROUNDS.merged;
      }
      q('#viewChanges [data-pa="cv-rdclear"]').click();
      await until(() => names().length === 7);
      check('Working changes goes back', [CB.roundView.get(SPACE), head()[0]], [null, 'me/ACME-12 vs origin/main']);
      {
        // two files of a repo with one name keep their folder, at any width
        const twinPath = '/web/src/reports/ExportButton.tsx', space = CHG.all.files[0].path.slice(0, -'/api/README.md'.length);
        CHG.mode = 'ok';
        CHG.all.files.push({ path: space + twinPath, rel: twinPath.slice(1), status: 'A', repo: 'web', changes: [{ kind: 'add', start: 0, end: 4, id: 'tw1' }] });
        await loadChanges();
        await until(() => names().filter(n => n === 'ExportButton.tsx').length === 2);
        const dirs = qa('#cvList .cvp-file').map(r => [words(r.querySelector('.cvp-n')), r.querySelector('.cvp-d')]).filter(([, d]) => d);
        check('two files with one name keep their folder beside it, the others fold theirs as before',
          [dirs.filter(([, d]) => d.classList.contains('cvp-twin')).map(([n, d]) => [n, words(d), getComputedStyle(d).display !== 'none']), dirs.filter(([n, d]) => n !== 'ExportButton.tsx' && d.classList.contains('cvp-twin')).length],
          [[['ExportButton.tsx', 'src/invoices', true], ['ExportButton.tsx', 'src/reports', true]], 0]);
        CHG.all.files.pop();
        await loadChanges();
      }
      {
        await sleep(50);
        const targets = () => qa('#cvList .pa-row > .tp-cr, #cvList .cvp-repo').filter(el => el.offsetParent), stop = () => targets().filter(el => el.tabIndex === 0);
        const before = [targets().length > 1, stop().length], first = stop()[0];
        first.focus();
        key(first, 'ArrowDown');
        const moved = [stop().length, stop()[0] !== first, document.activeElement === stop()[0]];
        const hadLabel = qa('#cvList .cvp-repo').some(el => el.offsetParent);
        key(document.activeElement, 'ArrowLeft');
        const onLabel = !hadLabel || document.activeElement.matches('.cvp-repo');
        if (hadLabel) key(document.activeElement, 'ArrowDown');
        check('G-25: the list of changes is one Tab stop, on its files; ArrowDown moves the stop with the keyboard; ← reaches the repo\'s label and ↓ comes back to its first file', [before, moved, onLabel, !!document.activeElement.closest('.pa-row'), stop().length], [[true, 1], [1, true, true], true, true, 1]);
      }
      {
        // two long names with one beginning, in a narrow pane: each is cut in the middle and keeps its end
        const space = CHG.all.files[0].path.slice(0, -'/api/README.md'.length), long = ['very_long_formatter_name_for_columns_of_invoices.go', 'very_long_formatter_name_for_columns_of_payments.go'];
        for (const n of long) CHG.all.files.push({ path: `${space}/api/${n}`, rel: `api/${n}`, status: 'A', repo: 'api', changes: [{ kind: 'add', start: 0, end: 4, id: n.slice(-9) }] });
        await loadChanges();
        await until(() => long.every(n => names().includes(n)));
        // the left slot's width is the app's to set (want.left, layoutSizes): an inline width is laid over at the next resize.
        // It settles, then the names are fitted to it (the app's ResizeObserver; this page gets no frame for it)
        const settle = async w => { want.left = parseInt(w, 10); layoutSizes('left'); dispatchEvent(new Event('resize')); await sleep(300); dispatchEvent(new Event('resize')); await sleep(50); };
        await settle('300px');
        const inkRight = el => { const r = document.createRange(); r.selectNodeContents(el); return r.getBoundingClientRect().right; };
        const parts = long.map(n => row(n).querySelector('.cvp-n')).map((el, k) => {
          const h = el.querySelector('.h'), t = el.querySelector('.t'), tx = el.closest('.tp-tx'), at = long[k].length - t.textContent.length;
          return { whole: el.textContent === long[k], fits: tx.scrollWidth <= tx.clientWidth + 1, tail: t.textContent, onBoundary: changesutil.tailStarts(long[k]).includes(at),
            dots: getComputedStyle(h, '::after').content, gap: Math.round(t.getBoundingClientRect().left - h.getBoundingClientRect().right), dotsAt: Math.round(h.getBoundingClientRect().right - inkRight(h)) };
        });
        check('a long name is cut in the middle, measured: the whole name still its text, nothing cut by the column, the tail whole and starting on a word, so two with one beginning read apart',
          [parts.map(x => [x.whole, x.fits, x.onBoundary]), parts[0].tail !== parts[1].tail, parts.map(x => /^(of_)?(invoices|payments)\.go$/.test(x.tail))], [[[true, true, true], [true, true, true]], true, [true, true]]);
        check('the "…" sits on the head\'s last letter and the tail follows it: no blank either side',
          parts.map(x => [x.dots, x.gap <= 2, x.dotsAt > 0 && x.dotsAt <= 16]), [['"…"', true, true], ['"…"', true, true]]);
        check('a cut name is never cut a second time by its cell: it ends inside the cell, before whatever follows it there',
          qa('#viewChanges .cvp-n.cut').map(el => { const tx = el.closest('.tp-tx'), r = el.getBoundingClientRect(), nx = el.nextElementSibling; return r.right <= (nx ? nx.getBoundingClientRect().left : tx.getBoundingClientRect().right) + 1 && tx.scrollWidth <= tx.clientWidth + 1; }), [true, true]);
        const count = qa('#viewChanges .tp-tab')[1].querySelector('.tp-c');
        check('narrow, Uncommitted keeps its count, whole', [tabs()[1][0], words(count), !!count.offsetParent, count.scrollWidth <= count.clientWidth + 1], ['Uncommitted', '1', true, true]);
        {
          // N-T2: three- and four-digit counts at 300 and 480: every count whole and inside its pill
          const sized = async w => {
            await settle(`${w}px`);
            const cs = qa('#viewChanges .tp-tab .tp-c');
            cs[0].textContent = '1223'; cs[1].textContent = '223';
            await sleep(50);
            const row0 = q('#viewChanges .cvp-row').getBoundingClientRect();
            return qa('#viewChanges .tp-tab').map(t => { const c = t.querySelector('.tp-c'), cr = c.getBoundingClientRect(), tr = t.getBoundingClientRect();
              return [c.textContent, c.scrollWidth <= c.clientWidth + 1 || c.clientWidth === 0 && cr.width > 0, cr.left >= tr.left - 0.5 && cr.right <= tr.right + 0.5, tr.right <= row0.right + 0.5, Math.round(tr.top) === Math.round(qa('#viewChanges .tp-tab')[0].getBoundingClientRect().top)]; });
          };
          const want = [['1223', true, true, true, true], ['223', true, true, true, true]];
          check('N-T2 at 300: the tabs\' counts never shrink or clip, each inside its pill, the pills inside the row on one line', await sized(300), want);
          const chip300 = q('#viewChanges .pa-bar > .pa-fcm'), lbl = q('#viewChanges .tp-tab .cvp-tl');
          check('narrow, "All" stays whole: the longer tab name is the one that gives way', (l => l.scrollWidth <= l.clientWidth + 1)(qa('#viewChanges .tp-tab .cvp-tl')[0]), true);
          check('narrow, a folder too squeezed to read is not drawn as a sliver beside its file', qa('#viewChanges .cvp-file .cvp-d').filter(d => d.offsetParent).every(d => d.getBoundingClientRect().width >= 28 || d.scrollWidth <= d.clientWidth + 1), true);
          check('N-T2 at 300: the Filter chip is still there to click, and a tab\'s name is what gave way if anything did', [!!chip300 && chip300.getBoundingClientRect().width >= 24, getComputedStyle(lbl).textOverflow], [true, 'ellipsis']);
          // a true 480: the right slot shut, so the editor's minimum leaves the left slot its width
          const rightWas = CB.panes.visible('right') ? CB.panes.active('right') : '';
          if (rightWas) CB.panes.hide('right');
          await settle('480px');
          const trueW = Math.round(q('#sidebar').getBoundingClientRect().width);
          const at480 = await sized(480), named = qa('#viewChanges .tp-tab .cvp-tl').every(l => l.scrollWidth <= l.clientWidth + 1), chipW = Math.round(q('#viewChanges .pa-bar > .pa-fcm').getBoundingClientRect().width);
          check('N-T2 at a true 480: the counts whole again, and a name gives way only once the Filter chip is down to its icon', [at480, named || chipW <= 30, trueW >= 470], [want, true, true]);
          check('at 480 the Filter chip says its words and both tab names are whole: nothing gave way that had room', [chipW > 30, named], [true, true]);
          if (rightWas) CB.panes.show(rightWas);
          await settle('300px');
        }
        const fold = q('#viewChanges .pa-bar > .pa-fcm'), fr = fold.getBoundingClientRect(), cx = fr.left + fr.width / 2;
        const hitAt = y => { const el = document.elementFromPoint(cx, y); return !!el && (el === fold || fold.contains(el)); };
        check('the folded filter chip takes clicks in its whole 24px square: just above and just below its 22px box', [Math.round(fr.height) < 24, hitAt(fr.top - 0.6), hitAt(fr.bottom + 0.6), hitAt(fr.top + fr.height / 2), fold.querySelector('.cvp-fl') ? getComputedStyle(fold).overflowX : 'no span'], [true, true, true, true, 'visible']);
        {
          const arrows = ['#chgPrev', '#chgNext'].map(q).filter(b => b && b.getClientRects().length), b = arrows[0], r = b ? b.getBoundingClientRect() : null;
          const reach = b ? parseFloat(getComputedStyle(b, '::after').width) : 0, cy = r ? r.top + r.height / 2 : 0;
          const at = x => { const el = document.elementFromPoint(x, cy); return !!el && arrows.some(a => a === el || a.contains(el)); };
          check('narrow, a change arrow drawn under 24 wide still takes a 24px square of clicks', [!!b, r ? Math.round(r.width) < 24 : null, reach >= 24, r ? at(r.left + 1) && at(r.right - 1) : null], [true, true, true, true]);
          const own = a => { const ar = a.getBoundingClientRect(), x = ar.left + ar.width / 2; return [x - 11.5, x + 11.5].map(px => { const el = document.elementFromPoint(px, cy); return !!el && (el === a || a.contains(el)); }); };
          check('side by side, each arrow keeps its own 24 wide: 11.5px either side of its middle is its own (W65-7)', arrows.map(own), arrows.map(() => [true, true]));
        }
        {
          // Z6-32 at the default 262 and Z6-28 at the least 160: the row's words whole, or its icons; nothing spills
          const rowAt = async w => { await settle(`${w}px`); const row = q('#viewChanges .cvp-row'), fold = q('#viewChanges .pa-bar > .pa-fcm'), local = q('#viewChanges [data-cv-tab="local"] .cvp-tl');
            return [local.getClientRects().length ? local.clientWidth >= 0.7 * local.scrollWidth : 'hidden', !!q('#viewChanges [data-cv-tab="local"] .cvp-ti') && q('#viewChanges [data-cv-tab="local"] .cvp-ti').getClientRects().length > 0, fold.innerText.trim(), fold.getAttribute('aria-label'), row.scrollWidth <= row.clientWidth + 1]; };
          // (this page's fallback font is wider than the app's: at 262 the app shows Uncommitted whole)
          check('at the default 262 the filter row gives Uncommitted its room: the filter is its funnel, its words its name (Z6-32)', await rowAt(262), [true, false, '', 'Filter: every file', true]);
          check('at the least 160 Uncommitted is its icon and count, the filter its funnel: no tab cut to a letter (Z6-28)', await rowAt(160), ['hidden', true, '', 'Filter: every file', true]);
          const fsWas = document.documentElement.style.getPropertyValue('--fs-md');
          document.documentElement.style.setProperty('--fs-md', '15.5px');
          check('at 240 with the text at size 16 Uncommitted is its icon and count again, not its name cut (Z7-25)', await rowAt(240), ['hidden', true, '', 'Filter: every file', true]);
          document.documentElement.style.setProperty('--fs-md', fsWas);
          // G-34: at 240 Pull is its count alone, 24px wide at the least; the branch fitted beside it with
          // its words as before (from 262: at 240 again, after the text size above, the
          // head would keep the fit it made at size 16)
          await settle('262px');
          await settle('240px');
          const pull = q('#tbPull'), pr = pull.getBoundingClientRect(), px = (pr.left + pr.right) / 2, py = (pr.top + pr.bottom) / 2;
          const mine = (x, y) => { const el = document.elementFromPoint(x, y); return !!el && (el === pull || pull.contains(el)); };
          check('G-34: at 240 Pull is its count alone, 24px wide at the least, its clicks 11.5px left and right of its middle and 11.5 above and below; the branch still fitted beside it with its words, nothing past its box',
            [pull.hasAttribute('data-tight'), words(pull.querySelector('.cv-pull-n')), pr.width >= 24, [mine(px - 11.5, py), mine(px + 11.5, py), mine(px, py - 11.5), mine(px, py + 11.5)],
              q('#viewChanges .cvp-top').dataset.bn || '', wbutil.overflows(q('#viewChanges .cvp-bn')), wbutil.overflows(q('#viewChanges .tp-head'))],
            [true, '12', true, [true, true, true, true], '', false, false]);
        }
        q('#sidebar').style.width = '';
        CHG.all.files.splice(-2);
        await loadChanges();
      }
      check('w133c: every titled element shown at the end shows its tooltip in the app popover', await tipSweep(document), []);
      check('the page threw no error', ERRORS, []);
    } catch (err) { OUT.error = String((err && err.stack) || err); } finally {
      OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
      document.getElementById('out').textContent = JSON.stringify(OUT, null, 1);
    }
  });
})();
