'use strict';
// b3editorcases.js: the browser test of the editor flows, run in b3editor.html (run.mjs): the Files
// tree keeps a folder's name whole before its branch label; a click in the tree opens one preview
// tab that the next click replaces, a double click keeps it; a new file's diff has no empty half,
// says "New file" once and its tab is "Changes:"; C at the caret comments that line with the whole
// composer in view and the keyboard in it; the outdated comments fold into one line that unfolds to
// rows with their Markdown rendered and the agent's answer; closing an edited tab offers Save; a
// picture opens as a picture (its pixels, a click for its real size, one preview tab), another
// binary says what it is; the diff toolbar fits a 480px and a 400px editor; tabs shrink before the strip scrolls and, overflowing, keep the active one
// in view under "N ▾".
// It writes {cases: [{label, ok, got, want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(50); } return true; }
  // waitFor: until for a wait the steps after it rely on (until fails loudly on a timeout)
  const waitFor = until;
  // diffsDone: every diff editor's diff is computed (Monaco's worker answered)
  const diffsDone = () => monaco.editor.getDiffEditors().every(d => !!d.getDiffComputationResult());
  const q = s => document.querySelector(s);
  const qa = s => [...document.querySelectorAll(s)];
  const words = el => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
  const tabs = () => qa('.eg-tab').map(t => [words(t.querySelector('.eg-tab-name')), t.classList.contains('preview')]);
  const trow = name => qa('#tree .trow').find(r => words(r.querySelector('.tn')) === name);
  const key = (el, k, extra = {}) => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, code: extra.code || 'Key' + k.toUpperCase(), bubbles: true, cancelable: true, ...extra }));
  addEventListener('DOMContentLoaded', async () => {
    try {
      const { SPACE, repos } = B3;
      await waitFor(() => READY && S.pid === 'acme-12' && !!CB.reviews.state(SPACE) && !!trow('api'));

      // ---- drafts left from last time: Discard is a hold, asking nothing; the notice goes at once and
      // comes back on Undo, the drafts deleted only once the hold ends
      {
        const notice = () => qa('.cb-banner-info').find(b => /notes\.md has unsaved changes from last time/.test(words(b)));
        const deletes = () => CALLS.filter(c => c.startsWith('DELETE /api/drafts'));
        const discarding = () => FAKE.records.find(r => r.kind === 'hold' && r.state === 'held' && r.text === 'Discarding the unsaved changes of notes.md');
        await waitFor(() => !!notice(), 8000);
        notice().querySelector('[data-a="discard"]').click();
        await waitFor(() => !!discarding());
        check('Discard of the drafts left asks nothing: a hold saying they cannot be brought back, the notice gone, nothing deleted yet',
          [discarding().also, !!q('.cf-dialog'), !!notice(), deletes()], ['They cannot be brought back.', false, false, []]);
        await CB.activity.undo(discarding().id);
        await waitFor(() => !!notice());
        check('its Undo deletes nothing and brings the notice back', [deletes(), DRAFTS.length], [[], 1]);
        notice().querySelector('[data-a="discard"]').click();
        await waitFor(() => !!discarding());
        await FAKE.goOutNow(discarding().id);
        await waitFor(() => deletes().length === 1);
        check('once the hold ends, the drafts are deleted and the notice stays gone',
          [deletes(), DRAFTS.length, !!notice()], [[`DELETE /api/drafts?project=acme-12&path=${encodeURIComponent(SPACE + '/api/notes.md')}`], 0, false]);
      }

      // ---- a3-69: the Files tree at 276px
      const side = q('#sidebar') || q('#tree').parentElement;
      q('#tree').style.width = '276px';
      await sleep(100);
      await waitFor(() => !window.wordclip || wordclip.settled(q('#tree')));
      const cut = el => el.scrollWidth > el.clientWidth + 1;
      // a branch is an identifier: it shows whole, cut where a token ends, or gives way (W119d), never
      // cut inside a token by CSS
      const tagWays = repos.map(n => { const b = trow(n).querySelector('.tbn'); return !b ? 'none' : b.dataset.wclip || (cut(b) ? 'cut by CSS' : 'whole'); });
      check('at 276px every repo folder shows its whole name; the long branch label is what gives way, whole, cut at a token or gone',
        [repos.map(n => cut(trow(n).querySelector('.tn'))), tagWays.every(w => w !== 'cut by CSS'), tagWays.some(w => w === 'cut' || w === 'gone'), q('#tree').scrollWidth <= 277],
        [[false, false, false], true, true, true]);
      q('#tree').style.width = '';

      // ---- FA7: the branch every repo shares is named once, on the root row (a ticket's workspace
      // root is no repo: no branch of its own); a dirty repo has a dot
      const rootWas = { ...S.status };
      Object.assign(S.status, { branch: '', dirty: false });
      renderTree();
      const dots = qa('#tree .tdirty');
      check('the tree names the shared branch once',
        [qa('#tree .tbranch').length, !!q('#tree .trow.root > .tbranch'), q('#tree .trow.root > .tbranch') && q('#tree .trow.root > .tbranch').title,
          dots.map(d => [d.textContent, Math.round(d.getBoundingClientRect().width), Math.round(d.getBoundingClientRect().height), d.getAttribute('aria-label'), d.parentElement.querySelector('.tn').textContent])],
        [1, true, 'All 4 repos are on someone/ACME-12-retry-the-export-uploads', [['', 6, 6, 'Uncommitted changes', 'api']]]);
      const x0 = n => Math.round(trow(n).querySelector('.tn').getBoundingClientRect().left);
      check("repo rows' names start where a plain folder's would", repos.map(x0).every(x => x === x0('api')), true);
      // the root row at a 280px sidebar with a 60-char path: the shared branch shows whole after the
      // name, the path is cut from the left and ends in the folder's name; with under 60px of room
      // left it hides; its tooltip is the whole path
      const pj = proj(), pathWas = pj.path, long = '/Users/someone/code/acme-company/workspaces/myspaces/' + 'ACME-12';
      const topRows = S.tree.get(''), branchWas = topRows.map(e => e.branch);
      for (const e of topRows) if (e.branch) e.branch = 'me/ACME-12';
      pj.path = long;
      q('#tree').style.width = '280px';
      renderTree();
      await sleep(50);
      const rootRow = q('#tree .trow.root'), rb = rootRow.querySelector(':scope > .tbranch'), tp = rootRow.querySelector('.tpath');
      const fRow = rootRow.getBoundingClientRect(), fPath = tp.getBoundingClientRect(), text = tp.firstChild, end = document.createRange(), start = document.createRange();
      end.setStart(text, text.length - 1 - 'ACME-12'.length); end.setEnd(text, text.length - 1);
      start.setStart(text, 1); start.setEnd(text, 2);
      const fEnd = end.getBoundingClientRect(), fStart = start.getBoundingClientRect();
      check('owner FA7: at a 280px sidebar the root row shows the shared branch whole after the name; the path (60 chars) is cut from the left, ending in the whole folder name, its tooltip whole',
        [long.length, rb.scrollWidth <= rb.clientWidth + 1, rb.getBoundingClientRect().left >= rootRow.querySelector('.tn').getBoundingClientRect().right, rb.getBoundingClientRect().right <= fRow.right,
          fPath.width > 60, tp.scrollWidth > tp.clientWidth, fEnd.left >= fPath.left - 1 && fEnd.right <= fPath.right + 1, fStart.left < fPath.left, tp.title, fPath.right <= fRow.right],
        [60, true, true, true, true, true, true, true, long, true]);
      q('#tree').style.width = '240px';
      await sleep(50);
      const roomLeft = Math.round(rootRow.querySelector('.tpath-room').getBoundingClientRect().width);
      check('with under 60px of room the path hides; the branch still shows whole',
        [roomLeft < 60, getComputedStyle(tp).display, rb.scrollWidth <= rb.clientWidth + 1, rb.getBoundingClientRect().right <= rootRow.getBoundingClientRect().right], [true, 'none', true, true]);
      topRows.forEach((e, i) => { e.branch = branchWas[i]; });
      renderTree();
      await sleep(50);
      const longB = q('#tree .trow.root > .tbranch'), longN = longB.querySelector('.tbn');
      wordclip.fit(longN);
      // W119d: a branch is an identifier: wider than the row on its own it is cut where a token ends
      // (wordclip), or gives way, brackets and all; never cut inside a token
      check('a branch wider than the row on its own is cut where a token ends, or gives way, inside the row; its tooltip names it',
        [['cut', 'gone'].includes(longN.dataset.wclip), longB.getBoundingClientRect().right <= q('#tree .trow.root').getBoundingClientRect().right + 0.5, longB.title.includes(longB.textContent)], [true, true, true]);
      pj.path = pathWas;
      q('#tree').style.width = '';
      Object.assign(S.status, rootWas);
      renderTree();
      check('a root with a branch of its own keeps it, and its repos keep theirs', qa('#tree .tbranch').length, 5);
      // (its tooltip's first line: a repo row's names its branch on the next, W119d)
      check('a teal row says what its colour means', [...new Set(qa('#tree .trow[class*="chg-"]').map(r => `${r.dataset.d ? 'dir' : 'file'} ${[...r.classList].find(c => c.startsWith('chg-'))}: ${r.title.split('\n')[0]}`))].sort(), ['dir chg-M: Holds changes not reviewed yet']);

      // ---- a3-01 / a3-02: one preview tab from the tree; a double click keeps it
      trow('api').click();
      await waitFor(() => !!trow('long.go'));
      check("a changed file's row says its change", [...new Set(qa('#tree .trow:not([data-d])[class*="chg-"]').map(r => `${[...r.classList].find(c => c.startsWith('chg-'))}: ${r.title}`))].sort(), ['chg-A: Added, not reviewed yet', 'chg-M: Modified, not reviewed yet']);
      {
        // Z6-20: a changed file says so by its neutral status letter, its name the row's own colour, no row tinted;
        // a right click is the row's menu
        const changed = qa('#tree .trow:not([data-d])[class*="chg-"]'), tint = qa('#tree .trow').filter(r => getComputedStyle(r).backgroundColor !== getComputedStyle(q('#tree')).backgroundColor && !r.matches('.sel, :hover'));
        check('a changed file in the tree has its status letter and a name in the one colour; no row tinted (Z6-20)',
          [[...new Set(changed.map(r => words(r.querySelector('.tmk'))))].sort(), changed.every(r => getComputedStyle(r.querySelector('.tn')).color === getComputedStyle(r).color), tint.map(r => r.dataset.p)], [['A', 'M'], true, []]);
        const row = changed.find(r => r.classList.contains('chg-M'));
        row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 200 }));
        const menuOf = () => qa('.cb-menu, #menu').find(m => m.getClientRects().length && /Copy path/.test(words(m)));
        await waitFor(menuOf, 3000);
        const menu = menuOf();
        check('a right click on a tree file opens its menu: Open, Open diff, Copy path, Copy relative path (Z6-20)', menu ? [...menu.querySelectorAll('[role="menuitem"]')].map(words).filter(Boolean) : null, ['Open', 'Open diff', 'Copy path', 'Copy relative path']);
        if (CB.menu) CB.menu.close();
        // the tab of a changed file: its name in the tab's own colour, its status letter after it (neutral, as the tree's)
        row.click();
        await waitFor(() => qa('.eg-tab .eg-tab-name[class*="chg-"]').length > 0, 5000);
        const tab = qa('.eg-tab').find(t => t.querySelector('.eg-tab-name[class*="chg-"]')), nm = tab && tab.querySelector('.eg-tab-name'), mk = tab && tab.querySelector('.eg-tab-mk');
        check('a changed file\'s editor tab: its name in the one colour, a neutral status letter after it, the change in its title (Z6-20 follow-up)',
          tab ? [getComputedStyle(nm).color === getComputedStyle(tab).color, words(mk), mk && getComputedStyle(mk).color === getComputedStyle(nm).color ? 'same' : 'dim', /not reviewed yet|reviewed/.test(tab.title)] : null,
          [true, 'M', 'dim', true]);
      }
      trow('long.go').click();
      await waitFor(() => tabs().some(t => t[0] === 'long.go'));
      trow('store.go').click();
      await waitFor(() => tabs().some(t => t[0] === 'store.go'));
      check('a click in the Files tree opens a preview tab, and the next click replaces it', tabs(), [['store.go', true]]);
      trow('store.go').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      await waitFor(() => tabs().some(t => t[0] === 'store.go' && !t[1]));
      trow('long.go').click();
      await waitFor(() => tabs().length === 2);
      check('a double click keeps the tab: the next file opens beside it', tabs(), [['store.go', false], ['long.go', true]]);

      // ---- closing an edited tab asks nothing: its edits are kept as its draft first, and Undo opens
      // it again, still unsaved; a draft the server does not keep keeps the tab, a failure saying why
      {
        const path = SPACE + '/api/long.go', f = CB.files.peek(path), shown = () => tabs().some(t => t[0] === 'long.go');
        const pill = text => qa('#toast > .nb:not(.mo-ghost)').find(t => words(t.querySelector('.nb-t')) === text);
        const puts = () => CALLS.filter(c => c.startsWith('PUT /api/drafts') && c.includes('long.go')).length;
        f.model.applyEdits([{ range: new monaco.Range(1, 1, 1, 1), text: '// edit\n' }]);
        const edited = f.model.getValue(), putsWas = puts();
        const closing = Promise.race([CB.groups.closeTabs(CB.groups.active().id, [path]), sleep(3000).then(() => 'waiting')]);
        await sleep(300);
        const asked = !!q('.cf-dialog');
        if (asked) q('.cf-dialog .cf-alt').click();
        const closed = await closing;
        const text = 'Closed long.go: its unsaved changes are kept as a draft';
        await until(() => !!pill(text), 3000);
        check('closing an edited tab asks nothing: its edits go to the server as its draft first, the tab closes, the model unsaved, with an Undo',
          [asked, closed, puts() > putsWas, shown(), f.dirty(), !!pill(text)], [false, true, true, false, true, true]);
        if (pill(text)) {
          pill(text).querySelector('.nb-undo').click();
          await until(() => shown(), 3000);
        }
        check('its Undo opens the tab again, the edits still unsaved', [shown(), f.model.getValue() === edited, f.dirty()], [true, true, true]);

        const realFetch = window.fetch;
        window.fetch = (url, o = {}) => (/\/api\/drafts\?/.test(String(url)) && String(o.method).toUpperCase() === 'PUT'
          ? Promise.resolve(new Response(JSON.stringify({ error: 'disk full' }), { status: 500, headers: { 'Content-Type': 'application/json' } })) : realFetch(url, o));
        f.model.applyEdits([{ range: new monaco.Range(1, 1, 1, 1), text: '// more\n' }]);
        const kept = await Promise.race([CB.groups.closeTabs(CB.groups.active().id, [path]), sleep(3000).then(() => 'waiting')]);
        if (q('.cf-dialog')) q('.cf-dialog .cf-cancel').click();
        window.fetch = realFetch;
        const no = 'Not closed: the unsaved changes of long.go could not be kept';
        await until(() => !!pill(no), 3000);
        check('a draft the server does not keep: the tab stays, a failure saying why',
          [kept, shown(), f.dirty(), pill(no) ? words(pill(no).querySelector('.nb-w small')) : ''], [false, true, true, 'Workbench did not keep the draft: disk full. Save or discard them, then close.']);
        if (pill(no)) pill(no).querySelector('[data-nb="x"]').click();
        await f.discard();
      }

      // ---- a3-07 / a3-08: a new file's diff
      localStorage.setItem('cb.leftTool', JSON.stringify('changes'));
      await CB.groups.open(SPACE + '/api/long.go', { kind: 'review', preview: true, focus: true });
      const rv = () => q('.cb-review');
      await waitFor(() => rv() && rv().dataset.kind === 'new' && qa('.cb-review .monaco-diff-editor .view-line').length > 5, 30000);
      // the diff comes from Monaco's worker, in real time, which the virtual clock does not wait for;
      // the pause after it is the layout's own timers
      await waitFor(diffsDone, 30000);
      await sleep(400);
      const mod = monaco.editor.getDiffEditors()[0], li = mod.getOriginalEditor().getLayoutInfo(), mi = mod.getModifiedEditor().getLayoutInfo();
      check('a new file\'s diff gives its empty side the least room, not half', [rv().dataset.layout === 'unified' || li.width < mi.width / 4], [true]);
      // Z7-12: the empty side has no line numbers, and Unified draws no phantom base row "1" above the file
      const shownNumbers = () => qa('.cb-review .original-in-monaco-diff-editor .line-numbers').filter(e => e.getClientRects().length && words(e)).length;
      const layoutBtn = name => qa('.cb-review button').find(b => words(b) === name);
      const was = rv().dataset.layout;
      if (layoutBtn('Unified')) layoutBtn('Unified').click();
      await waitFor(() => rv().dataset.layout === 'unified');
      await sleep(300);
      check('Z7-12: a new file in Unified shows no phantom base row and no base line number',
        [rv().dataset.layout, qa('.cb-review .inline-deleted-margin-view-zone').length, shownNumbers()], ['unified', 0, 0]);
      if (was === 'side' && layoutBtn('Side-by-side')) layoutBtn('Side-by-side').click();
      await waitFor(() => rv().dataset.layout === was);
      await sleep(300);
      check('Z7-12: side by side, the empty side numbers no line either', [rv().dataset.layout, shownNumbers()], [was, 0]);
      check('it says New file once, in the head over the code; no banner repeats it; the tab is Changes:',
        [words(q('.cb-rv-head-cur')), words(q('.cb-rv-head-base')), qa('.cb-rv-banners .cb-banner').length, words(qa('.eg-tab.review .eg-tab-kind')[0])],
        ['New file · not in origin/main (bbbbbbbb)', '', 0, 'Changes:']);

      // ---- a3-11: C at the caret line, the composer whole in view and focused
      const ed = mod.getModifiedEditor();
      ed.setPosition({ lineNumber: 3, column: 1 });
      ed.focus();
      const tab = CB.review.of(ed.getContainerDomNode());
      tab.comment();
      await waitFor(() => !!q('.cb-cm-edit textarea'));
      await sleep(600);
      const box = q('.cb-cm-edit'), br = box.getBoundingClientRect(), er = ed.getDomNode().getBoundingClientRect();
      check('C with the caret on line 3 of a 120-line new file comments line 3, not the whole change', /\bL3\b/.test(words(box.querySelector('.cb-cm-where'))) && !/L1/.test(words(box.querySelector('.cb-cm-where'))) ? 'L3' : words(box.querySelector('.cb-cm-where')), 'L3');
      check('the whole composer is in view and has the keyboard', [br.height > 0, br.top >= er.top - 1, br.bottom <= er.bottom + 1, document.activeElement === q('.cb-cm-edit textarea')], [true, true, true, true]);
      // far down: the composer under the last visible line is scrolled into view
      key(q('.cb-cm-edit textarea'), 'Escape', { code: 'Escape' });
      await waitFor(() => !q('.cb-cm-edit textarea'));
      const last = ed.getVisibleRanges()[0].endLineNumber;
      ed.setPosition({ lineNumber: last, column: 1 });
      tab.comment();
      await waitFor(() => !!q('.cb-cm-edit textarea'));
      await sleep(600);
      const b2 = q('.cb-cm-edit').getBoundingClientRect(), e2 = ed.getDomNode().getBoundingClientRect();
      check('on the last visible line too: the box under it is scrolled whole into view', [b2.top >= e2.top - 1, b2.bottom <= e2.bottom + 1, document.activeElement === q('.cb-cm-edit textarea')], [true, true, true]);
      key(q('.cb-cm-edit textarea'), 'Escape', { code: 'Escape' });

      // ---- a3-65 / a3-22: the outdated comments' line
      await CB.groups.open(SPACE + '/api/store.go', { kind: 'review', preview: true, focus: true });
      const strip = () => q('.cb-rv-outdated');
      await waitFor(() => strip() && !strip().classList.contains('hidden') && /store\.go/.test(words(q('.eg-tab.active'))), 30000);
      check('the outdated comments are one folded line with their count, and say the agent answered one',
        [words(strip().querySelector('.cb-rv-od-text')), strip().querySelectorAll('.cb-rv-od-row').length, strip().querySelector('.cb-rv-od-head').getAttribute('aria-expanded'), strip().getBoundingClientRect().height <= 34],
        ['2 outdated comments · 1 answered', 0, 'false', true]);
      strip().querySelector('.cb-rv-od-head').click();
      await waitFor(() => strip().querySelectorAll('.cb-rv-od-row').length === 2);
      const r1 = strip().querySelector('.cb-rv-od-row[data-id="o1"]');
      check('unfolded, a row renders its Markdown (no ** marks), shows the agent\'s answer and keeps Resolve one click away',
        [words(r1.querySelector('.cb-rv-od-label')), words(r1.querySelector('.cb-rv-od-line')), /\*\*|`/.test(r1.textContent), !!r1.querySelector('.cb-rv-od-ans b, .cb-rv-od-ans strong'), words(r1.querySelector('.cb-rv-od-ans')), !!r1.querySelector('[data-c="resolve"]')],
        ['Disagreement · support', 'Disagreement · supportThe retry loop never backs off.', false, true, 'Agent: Added a backoff between tries.', true]);
      r1.querySelector('.cb-rv-od-line').click();
      await waitFor(() => !!strip().querySelector('.cb-rv-od-row.open'));
      check('a click on the row shows its whole text, the answer and a jump to where its lines were', [!!strip().querySelector('.cb-rv-od-row.open .cb-cm-body'), words(strip().querySelector('.cb-rv-od-row.open [data-od="goto"]'))], [true, 'Go to L9 now']);
      strip().querySelector('.cb-rv-od-head').click();
      await waitFor(() => strip().querySelectorAll('.cb-rv-od-row').length === 0);
      check('the line folds again', strip().querySelector('.cb-rv-od-head').getAttribute('aria-expanded'), 'false');
      // MO-flows-4: unfolding and folding ease the line's box to its new height, its rows there at once
      CB.motion.reduced(false);
      try {
        const h0 = strip().getBoundingClientRect().height;
        strip().querySelector('.cb-rv-od-head').click();
        const unfoldAnims = strip().getAnimations().length, rowsNow = strip().querySelectorAll('.cb-rv-od-row').length;
        for (const a of document.getAnimations()) a.finish();
        const h1 = strip().getBoundingClientRect().height;
        strip().querySelector('.cb-rv-od-head').click();
        const foldAnims = strip().getAnimations().length;
        for (const a of document.getAnimations()) a.finish();
        check('owner MO-flows-4: the outdated line unfolds and folds by its height, its rows there at once',
          [unfoldAnims >= 1, rowsNow, h1 > h0 + 20, foldAnims >= 1, strip().querySelectorAll('.cb-rv-od-row').length, Math.round(strip().getBoundingClientRect().height) === Math.round(h0)], [true, 2, true, true, 0, true]);
      } finally { CB.motion.reduced(null); }

      // ---- a3-30 / a3-50: the diff toolbar fits a 480px and a 400px editor, with one agent button
      const rvRoot = q('.eg.active .cb-review') || q('.cb-review'), bar = rvRoot.querySelector('.cb-rv-bar'), count = rvRoot.querySelector('.cb-rv-count');
      const fitAt = async (w, cls) => { rvRoot.style.width = w + 'px'; rvRoot.style.flex = 'none'; await until(() => { dispatchEvent(new Event('resize')); return rvRoot.clientWidth === w && rvRoot.classList.contains(cls) === (w < (cls === 'cb-rv-tight' ? 400 : 760)); }); await sleep(100); };
      const fits = () => bar.scrollWidth <= bar.clientWidth && count.getBoundingClientRect().right <= bar.getBoundingClientRect().right;
      // the count says … while Monaco's worker computes the diff, in real time
      await waitFor(diffsDone, 30000);
      await fitAt(480, 'cb-rv-narrow');
      check('at 480px the diff toolbar fits: nothing scrolls sideways, the count is short and its title the sentence, one agent button',
        [fits(), words(count), count.title, count.getAttribute('aria-label'), !!bar.querySelector('[data-a="send"]'), bar.querySelectorAll('[data-a="ask"]').length, bar.querySelector('[data-a="ask"]').title, getComputedStyle(bar).overflowX],
        [true, '0/1', '1 difference, 0 reviewed', '1 difference, 0 reviewed', false, 1, 'Ask the agent about this change', 'hidden']);
      await fitAt(399, 'cb-rv-tight');
      check('at 399px it still fits, and Collapse Unchanged Fragments leaves it for the right-click menu', [fits(), !!bar.querySelector('[data-a="collapse"]').offsetParent], [true, false]);
      {
        // Z7-27: in a 240px group nothing in the bar is cut: the files, the viewer and the count are in its ⋯
        await fitAt(240, 'cb-rv-tight');
        const br = bar.getBoundingClientRect(), cut = [...bar.children].filter(el => el.getClientRects().length && el.getBoundingClientRect().right > br.right + 0.5).map(el => el.dataset.a || el.className);
        const more = bar.querySelector('[data-a="more"]');
        check('at 240px nothing in the diff toolbar is cut, and its ⋯ holds what has no room (Z7-27)', [bar.scrollWidth <= bar.clientWidth, cut, !!more && !!more.offsetParent], [true, [], true]);
        more.click();
        await waitFor(() => qa('.cb-menu').some(m => m.getClientRects().length), 3000);
        const menu = qa('.cb-menu').find(m => m.getClientRects().length), items = menu ? [...menu.querySelectorAll('[role="menuitem"]')].map(m => words(m).replace(/^✓/, '')) : [];
        check('the ⋯ names the file of the files and goes to the next, picks the viewer and collapses, and says the count (Z7-27)',
          [/^file \d+ of \d+$/i.test(items[0] || ''), items.slice(1, 6), items[items.length - 1]], [true, ['Previous file', 'Next file', 'Side-by-side', 'Unified', 'Collapse unchanged fragments'], words(count)]);
        if (CB.menu) CB.menu.close();
      }
      CB.motion.reduced(false);
      // the count's fade is read as its words change (upon.js), not once the width settled: a loaded run
      // wakes past its 100 ms end (r22)
      const wordsWas = words(count), faded = upon(() => words(count) !== wordsWas && count.getAnimations().length > 0, 5000);
      await fitAt(1000, 'cb-rv-narrow');
      const countAnims = (await faded) ? 1 : 0;
      for (const a of document.getAnimations()) a.finish();
      CB.motion.reduced(null);
      check('at 1000px the count is the sentence again, and Collapse is back', [words(count), !!bar.querySelector('[data-a="collapse"]').offsetParent], ['1 difference, 0 reviewed', true]);
      check('owner MO-flows-4: the count cross-fades to its new words in tabular figures', [countAnims >= 1, count.classList.contains('mo-n'), getComputedStyle(count).fontVariantNumeric], [true, true, 'tabular-nums']);
      // w127j: at 900px the wide bar (the filter and Undo Revert always drawn, w127e) does not fit: it
      // is snug, as narrow, so nothing in it is cut off: the short count, the filter in the ⋯
      await fitAt(900, 'cb-rv-narrow');
      check('w127j: at 900px the bar is snug where the wide form does not fit: nothing cut, the count short, its title the sentence',
        [fits(), rvRoot.classList.contains('cb-rv-snug'), words(count), count.title, !!bar.querySelector('[data-a="more"]').offsetParent], [true, true, '0/1', '1 difference, 0 reviewed', true]);
      rvRoot.style.width = rvRoot.style.flex = '';
      // ---- G-03: a picture opens as a picture, another binary says what it is
      const bin = () => q('.eg.active .eg-bin');
      trow('shot.png').click();
      await waitFor(() => bin() && !bin().classList.contains('hidden') && /40 × 24 px/.test(words(bin().querySelector('.eg-bin-dim'))));
      const img = () => bin().querySelector('.eg-img'), body = () => bin().querySelector('.eg-bin-body');
      check('a PNG from the tree opens as a picture in a preview tab: its pixels and size in the head, fit to the pane, no "Binary file" text',
        [words(bin().querySelector('.eg-bin-head')).replace(/Fit$/, '').trim(), body().classList.contains('fit'), /Binary file/.test(bin().textContent), tabs().find(t => t[0] === 'shot.png')],
        ['shot.png40 × 24 px77 KB', true, false, ['shot.png', true]]);
      img().click();
      check('a click shows it at its real size, scrollable', [body().classList.contains('fit'), words(bin().querySelector('.eg-bin-zoom')), getComputedStyle(body()).overflow], [false, '100%', 'auto']);
      img().click();
      check('and a second click fits it again', body().classList.contains('fit'), true);
      const before = tabs().length;
      trow('shot2.png').click();
      await waitFor(() => tabs().some(t => t[0] === 'shot2.png'));
      check('the next picture clicked takes the same preview tab', [tabs().length, tabs().some(t => t[0] === 'shot.png'), tabs().find(t => t[0] === 'shot2.png')], [before, false, ['shot2.png', true]]);
      check('the Agent takes no picture as its context', CB.actions.selectionInfo(CB.groups.activeEditor()).f.binary, true);
      trow('data.bin').click();
      await waitFor(() => !!bin().querySelector('.eg-bin-state'));
      check('another binary says what it is and its size, with Copy path, over the editor',
        [words(bin().querySelector('.eg-bin-state p')), qa('.eg-bin-state [data-bin]').map(b => b.dataset.bin).includes('copy'), getComputedStyle(bin()).display !== 'none', !!bin().querySelector('.eg-img')],
        ['Binary data · 2 KB', true, true, false]);
      trow('store.go').click();
      await waitFor(() => /store\.go/.test(words(q('.eg-tab.active'))) && bin().classList.contains('hidden'));
      check('a text file shows the editor again', bin().classList.contains('hidden'), true);
      // a3-50: the editor's menu has one agent row, as the diff toolbar has one agent button; Send to
      // Claude Code is its key alone
      {
        const ed = CB.groups.activeEditor(), had = CB.claude;
        CB.claude = { ...(had || {}), available: () => true, label: () => '', send: () => {}, ask: () => {} };
        ed.setSelection(new monaco.Selection(1, 1, 2, 1));
        const rows = CB.actions.menuItems(ed).filter(it => it && it !== '-' && !it.hidden).map(it => it.label);
        check('a3-50: the editor menu has one agent row; Send to Claude Code keeps its key, off the menu',
          [rows.filter(l => /agent|claude/i.test(l)).length, rows.includes('Send to Claude Code'), CB.actions.list().some(a => a.id === 'cb.sendToClaude' && !!a.kbd)], [1, false, true]);
        CB.claude = had;
      }

      // ---- G-32: tabs shrink before the strip scrolls; overflowing, the active one stays in view under "N ▾"
      const eg = q('.eg.active'), stripEl = eg.querySelector('.eg-tabs');
      await waitFor(diffsDone, 30000); // a diff still being computed (in Monaco's worker, in real time) ends first: its tab closes next
      { const a = CB.groups.active(); await CB.groups.closeTabs(a.id, a.tabs.filter(t => !/store\.go$/.test(t.path) || t.kind !== 'file').map(t => t.key)); }
      if (!CB.groups.isOpen(SPACE + '/api/store.go', 'file')) await CB.open(SPACE + '/api/store.go', { focus: true });
      eg.style.width = '480px'; eg.style.flex = 'none';
      for (const n of [1, 2]) await CB.open(`${SPACE}/api/handler_number_${n}.go`, { focus: true });
      await sleep(200);
      const inView = el => { const a = el.getBoundingClientRect(), s = stripEl.getBoundingClientRect(), m = stripEl.querySelector('.eg-more'); return a.left >= s.left - 1 && a.right <= s.right - (m ? m.getBoundingClientRect().width : 0) + 1; };
      const fileTabs = () => qa('.eg.active .eg-tab');
      check('three tabs in a 480px editor are all in view, shrunk, with no overflow menu', [fileTabs().length, fileTabs().every(inView), !!stripEl.querySelector('.eg-more'), stripEl.scrollLeft], [3, true, false, 0]);
      for (let n = 3; n <= 9; n++) await CB.open(`${SPACE}/api/handler_number_${n}.go`, { focus: true });
      await sleep(200);
      const act = () => q('.eg.active .eg-tab.active');
      check('ten tabs overflow: the active one is whole in view, its ✕ showing, and "10 ▾" stands at the right end',
        [fileTabs().length, inView(act()), getComputedStyle(act().querySelector('.eg-tab-x')).visibility, words(stripEl.querySelector('.eg-more')), stripEl.classList.contains('cut-l')], [10, true, 'visible', '10▾', true]);
      stripEl.querySelector('.eg-more').click();
      await waitFor(() => qa('.cb-menu .cb-mi').length >= 10);
      const rows = qa('.cb-menu .cb-mi').filter(r => /\.go/.test(r.textContent));
      check('the menu lists every tab', rows.length, 10);
      rows.find(r => /store\.go/.test(r.textContent)).click();
      await waitFor(() => /store\.go/.test(words(act())));
      await sleep(100);
      check('a pick shows that tab, scrolled whole into view', [/store\.go/.test(words(act())), inView(act())], [true, true]);
      {
        // Z7-13: the active tab's ✕, drawn 16px, takes clicks 24px across
        const reach = el => { const r = el.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2, on = (px, py) => { const h = document.elementFromPoint(px, py); return !!h && (h === el || el.contains(h)); };
        return [Math.round(Math.min(r.width, r.height)) < 24, on(x, y - 11.5), on(x, y + 11.5), on(x - Math.max(11.5, r.width / 2 - 0.5), y)]; };
        check('Z7-13: the editor tab\'s ✕, drawn under 24px, takes clicks 11.5px above and below and beside its middle', reach(act().querySelector('.eg-tab-x')), [true, true, true, true]);
      }
      eg.style.width = ''; eg.style.flex = '';
      // a thread card's head stays one row when the card is narrow: its words give way, its actions stay
      {
        const stage = document.createElement('div');
        stage.style.cssText = 'position:fixed;left:8px;top:8px;width:260px';
        stage.innerHTML = '<div class="cb-cm cb-cm-resolved"><div class="cb-cm-head"><span class="cb-cm-chip">Resolved</span><span class="cb-cm-author">reviewer</span><span class="cb-cm-where">L120-L134 · base</span>'
          + '<span class="cb-cm-dim">sent 3 hours ago in round 2</span><span class="spacer"></span><button class="cb-cm-act" data-c="edit">Edit</button><button class="cb-cm-act" data-c="reopen">Reopen</button></div><div class="cb-cm-body">Body</div></div>';
        document.body.appendChild(stage);
        const head = stage.querySelector('.cb-cm-head'), hr = head.getBoundingClientRect(), tops = [...head.children].filter(el => el.getBoundingClientRect().width > 0).map(el => Math.round(el.getBoundingClientRect().top + el.getBoundingClientRect().height / 2));
        const acts = [...head.querySelectorAll('.cb-cm-act')].map(b => b.getBoundingClientRect());
        {
          // Z7-13: a card's actions (20px tall) and its leave-out tick (14px) take 24px of clicks
          const reach = el => { const r = el.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2, on = (px, py) => { const h = document.elementFromPoint(px, py); return !!h && (h === el || el.contains(h)); };
        return [Math.round(Math.min(r.width, r.height)) < 24, on(x, y - 11.5), on(x, y + 11.5), on(x - Math.max(11.5, r.width / 2 - 0.5), y)]; };
          head.insertAdjacentHTML('afterbegin', '<button class="cb-cm-tick" role="checkbox" aria-checked="true" style="margin:0 8px"></button>');
          stage.style.zIndex = '100000'; // above the app's rail, which this corner of the page has
          check('Z7-13: a card\'s Edit and Reopen take clicks 11.5px above and below their middle; the 14px tick 24px across',
            [...head.querySelectorAll('.cb-cm-act, .cb-cm-tick')].map(el => [el.className, ...reach(el).slice(1, el.classList.contains('cb-cm-tick') ? 4 : 3)]),
            [['cb-cm-tick', true, true, true], ['cb-cm-act', true, true], ['cb-cm-act', true, true]]);
          head.querySelector('.cb-cm-tick').remove();
          stage.style.zIndex = '';
        }
        check('a narrow thread card keeps Edit and Reopen on the head\'s one row, inside the card; the chip stays whole',
          [Math.max(...tops) - Math.min(...tops) <= 3, acts.every(r => r.right <= hr.right + 1 && r.left >= hr.left), acts.map(r => r.width > 20), head.querySelector('.cb-cm-chip').scrollWidth <= head.querySelector('.cb-cm-chip').clientWidth + 1],
          [true, true, [true, true], true]);
        // a table in the card scrolls in its own box: no word breaks, the card keeps its width
        const body = stage.querySelector('.cb-cm-body');
        body.innerHTML = '<table><thead><tr><th>status</th><th>meaning</th><th>retried</th><th>shown where</th></tr></thead><tbody><tr><td>implementing</td><td>the agent holds the ticket</td><td>never</td><td>the board and the header</td></tr></tbody></table>';
        const table = body.querySelector('table'), th = table.querySelector('th'), line = parseFloat(getComputedStyle(th).lineHeight) || 20;
        check('a table in a narrow thread card keeps whole words, scrolls inside the card and heads from the left',
          [th.getBoundingClientRect().height < line * 2, table.scrollWidth > table.clientWidth, table.getBoundingClientRect().right <= stage.getBoundingClientRect().right + 1, getComputedStyle(th).textAlign],
          [true, true, true, 'left']);
        stage.remove();
      }
      // r20fable-2: a card too narrow for its notes drops them whole, its date first, then its round,
      // never as slivers; a resolved card's words end on a whole line
      {
        const stage = document.createElement('div');
        stage.style.cssText = 'position:fixed;left:8px;top:8px';
        document.body.appendChild(stage);
        const card = () => CB.reviews.card({ cls: 'cb-cm-resolved', chip: 'Resolved', author: 'reviewer', where: 'L8801–8812', notes: [{ text: 'round 8' }, { text: 'Wed 10:12', title: 'Wednesday' }],
          acts: [{ c: 'edit', label: 'Edit' }, { c: 'reopen', label: 'Reopen' }], body: '#### Perceived Problem\nThe archive keeps `archived_from` after a retry, and the gate reads it before the reason is set on the request, so the account shows as full.\n\n#### Why\nIt reads it first.' });
        const shown = el => el.getBoundingClientRect().width > 0;
        const at = async w => {
          stage.style.width = w + 'px';
          stage.replaceChildren(card());
          CB.reviews.fitCards(stage); // as a thread's box is placed: a headless page delivers no ResizeObserver
          const head = stage.querySelector('.cb-cm-head'), dims = [...head.querySelectorAll('.cb-cm-dim')], where = head.querySelector('.cb-cm-where'), author = head.querySelector('.cb-cm-author');
          return [dims.filter(shown).map(words), dims.filter(shown).every(d => d.scrollWidth <= d.clientWidth + 1), where.scrollWidth <= where.clientWidth + 1, author.scrollWidth <= author.clientWidth + 1];
        };
        CB.motion.reduced(null);
        check('a wide card shows its notes whole', await at(605), [['round 8', 'Wed 10:12'], true, true, true]);
        // the widths a card needs: its head's items side by side, its gaps and the card's own edges
        const head = stage.querySelector('.cb-cm-head'), items = [...head.children].filter(el => !el.matches('.spacer')), gap = parseFloat(getComputedStyle(head).columnGap) || 0;
        const need = items.reduce((n, el) => n + el.getBoundingClientRect().width, 0) + gap * (items.length - 1) + (605 - head.clientWidth);
        const [round, date] = [...head.querySelectorAll('.cb-cm-dim')].map(d => d.getBoundingClientRect().width + gap);
        check('a card a little narrower drops its date whole, the round kept whole', await at(Math.ceil(need - date / 2)), [['round 8'], true, true, true]);
        check('narrower still, the round goes too; the line range and author stay whole', await at(Math.ceil(need - date - round / 2)), [[], true, true, true]);
        stage.style.width = '605px';
        CB.reviews.fitCards(stage);
        check('as the card grows again its notes come back', [...stage.querySelectorAll('.cb-cm-dim')].filter(shown).map(words), ['round 8', 'Wed 10:12']);
        stage.style.width = '375px';
        await sleep(120);
        const body = stage.querySelector('.cb-cm-body'), bb = body.getBoundingClientRect(), range = document.createRange();
        range.selectNodeContents(body);
        const lines = [...range.getClientRects()].filter(r => r.height > 0 && r.top < bb.bottom - 0.5);
        check('a resolved card\'s words end on a whole line: no line is cut through', [lines.length >= 2, lines.every(r => r.bottom <= bb.bottom + 0.5)], [true, true]);
        // r20 ruling: a draft's three actions give way before the author and its lines do: below the
        // fit they are icons, named and titled by their words; nothing is a sliver
        const draft = () => CB.reviews.card({ cls: 'cb-cm-draft', chip: 'Draft', author: 'reviewer', where: 'L1672–1680', notes: [{ text: 'round 2' }, { text: '3h ago' }],
          acts: [{ c: 'edit', label: 'Edit' }, { c: 'reword', label: 'Reword…' }, { c: 'discard', label: 'Discard' }], body: 'Say what `full` means.' });
        const drawn = w => {
          stage.style.width = w + 'px';
          stage.replaceChildren(draft());
          CB.reviews.fitCards(stage);
          const head = stage.querySelector('.cb-cm-head'), acts = [...head.querySelectorAll('.cb-cm-act')], whole = el => el.scrollWidth <= el.clientWidth + 1;
          return { head, acts, out: [head.classList.contains('cb-cm-iconic'), acts.map(a => shown(a.querySelector('svg')) ? 'icon' : words(a)), whole(head.querySelector('.cb-cm-author')), whole(head.querySelector('.cb-cm-where')), acts.every(whole), head.scrollWidth <= head.clientWidth + 1] };
        };
        check('a wide draft card shows its actions\' words', drawn(605).out, [false, ['Edit', 'Reword…', 'Discard'], true, true, true, true]);
        const narrow = drawn(375);
        check('at 375 its actions are icons; the author and its lines stay whole; nothing is cut', narrow.out, [true, ['icon', 'icon', 'icon'], true, true, true, true]);
        check('each icon keeps its words as its name and tooltip, and its action', narrow.acts.map(a => [a.getAttribute('aria-label'), a.title, a.dataset.c, a.getBoundingClientRect().width >= 20]),
          [['Edit', 'Edit', 'edit', true], ['Reword…', 'Reword…', 'reword', true], ['Discard', 'Discard', 'discard', true]]);
        { // W120b: a head 0.4px narrower than its items need is tight: its date goes whole; with no notes to give,
          // its actions become their icons (fitHead: wbutil.overflows, not whole pixels)
          // needOf is the card width its head needs whole: the head's max-content width (its items, gaps, padding
          // and border, unrounded) and the card's own edges beside it, read at 605
          const needOf = make => {
            stage.style.width = '605px';
            stage.replaceChildren(make());
            CB.reviews.fitCards(stage);
            const head = stage.querySelector('.cb-cm-head'), edges = 605 - head.getBoundingClientRect().width;
            head.style.width = 'max-content';
            const most = head.getBoundingClientRect().width;
            head.style.width = '';
            return most + edges;
          };
          const short = (make, read) => { const need = needOf(make); stage.style.width = `${need - 0.4}px`; stage.replaceChildren(make()); CB.reviews.fitCards(stage); return read(stage.querySelector('.cb-cm-head')); };
          const noted = short(card, head => [[...head.querySelectorAll('.cb-cm-dim')].filter(shown).map(words), head.classList.contains('cb-cm-iconic')]);
          const bare = () => CB.reviews.card({ cls: 'cb-cm-draft', chip: 'Draft', author: 'reviewer', where: 'L1672–1680', notes: [],
            acts: [{ c: 'edit', label: 'Edit' }, { c: 'reword', label: 'Reword…' }, { c: 'discard', label: 'Discard' }], body: 'Say what `full` means.' });
          const iconic = short(bare, head => head.classList.contains('cb-cm-iconic'));
          check('W120b: a card 0.4px narrower than its head needs gives up its date whole; one with no notes, its actions\' words', [noted, iconic], [[['round 8'], false], true]);
        }
        stage.remove();
      }
      {
        // a group taken down lets go of the strip it watched (r16d): the observers made as reset()
        // builds a fresh group are each disconnected by the next reset()
        const P = ResizeObserver.prototype, ob = P.observe, dis = P.disconnect, made = new Set();
        let gone = 0;
        P.observe = function (...a) { made.add(this); return ob.apply(this, a); };
        P.disconnect = function (...a) { if (made.has(this)) gone++; return dis.apply(this, a); };
        try { CB.groups.reset(); const n = made.size; CB.groups.reset(); check('resetting the editor groups disconnects the strip observer of each group it took down', [n > 0, gone >= n], [true, true]); }
        finally { P.observe = ob; P.disconnect = dis; }
      }
      {
        // a switch keeps its group's editor (perf r34): reset gives it to the fresh group, emptied (no
        // model, a context key it alone had set back, its find widget closed, not the focused one) and
        // not disposed, so Monaco does not rebuild its keybindings each switch
        const groupEds = () => CB.editor.list().filter(e => e.getContainerDomNode().isConnected && !!e.getContainerDomNode().closest('.eg'));
        await CB.open(SPACE + '/api/store.go', { focus: true });
        await waitFor(() => groupEds().some(e => e.getModel()), 3000);
        const ed = groupEds().find(e => e.getModel()), disposed = [];
        ed.onDidDispose(() => disposed.push(ed));
        ed.focus();
        ed.trigger('test', 'actions.find');
        const found = () => { const fc = ed.getContribution('editor.contrib.findController'); return !!fc && fc.getState().isRevealed; };
        const opened = found(), ck = CB.editor.contextKey('r34Kept', false);
        ck.set(true, ed);
        const own = ck.get(ed);
        CB.groups.reset();
        check('a reset keeps the group\'s editor for the fresh group: emptied, its own context key back, find closed, not focused, not disposed (perf r34)',
          [opened, own, groupEds().includes(ed), ed.getModel(), ck.get(ed), found(), CB.editor.focused() === ed, disposed.length], [true, true, true, null, false, false, false, 0]);
      }
      {
        // Alt+W and Alt+Shift+T work with the focus out of any editor, as the tab menu says (Z7-23)
        if (!CB.groups.isOpen(SPACE + '/api/store.go', 'file')) await CB.open(SPACE + '/api/store.go', { focus: true });
        await waitFor(() => CB.groups.isOpen(SPACE + '/api/store.go', 'file'), 3000);
        const open = () => CB.groups.isOpen(SPACE + '/api/store.go', 'file');
        const chord = (code, shiftKey) => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: code === 'KeyW' ? '∑' : 'ˇ', code, altKey: true, shiftKey, bubbles: true, cancelable: true }));
        document.activeElement && document.activeElement.blur && document.activeElement.blur();
        const closedWas = CB.groups.closedCount();
        chord('KeyW', false);
        await waitFor(() => !open(), 3000);
        const shut = [open(), CB.groups.closedCount() === closedWas + 1];
        document.activeElement && document.activeElement.blur && document.activeElement.blur();
        chord('KeyT', true);
        await waitFor(() => open(), 3000);
        check('with no editor focused, Alt+W closes the active tab and Alt+Shift+T opens it again (Z7-23)', [shut, open()], [[false, true], true]);
      }
      {
        // a folder opened while its listing hangs shows skeleton rows under it at once, gone with the answer (G-02)
        const realFetch = window.fetch; let release = null; const held = new Promise(r => { release = r; });
        window.fetch = (url, o) => (String(url).includes('/api/tree') ? held.then(() => realFetch(url, o)) : realFetch(url, o));
        const name = B3.repos[0], row = trow(name);
        if (row.classList.contains('open')) { row.click(); await sleep(50); }
        trow(name).click();
        await sleep(30);
        const r1 = trow(name), sk = r1 && r1.nextElementSibling;
        const during = [r1.classList.contains('open'), !!sk && sk.classList.contains('tree-sk'), sk ? sk.querySelectorAll('.pa-sk').length : 0, sk ? parseFloat(sk.style.paddingLeft) > parseFloat(r1.style.paddingLeft) : false];
        release();
        window.fetch = realFetch;
        await waitFor(() => !q('#tree .tree-sk'), 3000);
        check('a folder whose listing hangs shows skeleton rows under it at once, indented as its children, gone once it answers (G-02)',
          [during, !!q('#tree .tree-sk')], [[true, true, 3, true], false]);
      }
      {
        // an editor whose suggest widget is built after a diff editor went (built when the page is idle,
        // so late on a busy page: here idle never comes) still builds it, and so shows completions
        const ric = window.requestIdleCallback, host = document.createElement('div');
        let ed;
        window.requestIdleCallback = () => 0;
        try { ed = monaco.editor.create(host, { model: null }); } finally { window.requestIdleCallback = ric; }
        monaco.editor.createDiffEditor(document.createElement('div'), {}).dispose();
        let built;
        try { built = !!ed.getContribution('editor.contrib.suggestController').widget.value; } catch (err) { built = String(err.message); }
        ed.dispose();
        check('a suggest widget built after a diff editor was disposed is built (Monaco\'s hover factory points at live services)', built, true);
      }
      {
        // the review tab's unsaved-changes banner: Discard drops them at once, asking nothing, and its
        // Undo puts them back, unsaved
        await CB.groups.open(SPACE + '/api/store.go', { kind: 'review', preview: true, focus: true });
        const f = await CB.files.get(SPACE + '/api/store.go');
        const disk = f.model.getValue();
        f.model.applyEdits([{ range: new monaco.Range(1, 1, 1, 1), text: '// mine\n' }]);
        const edited = f.model.getValue(), ban = () => q('.cb-rv-ban[data-kind="dirty"]');
        await waitFor(() => !!ban(), 8000);
        check('the banner\'s Discard reads as an action that goes at once', words(ban().querySelector('[data-b="discard"]')), 'Discard');
        ban().querySelector('[data-b="discard"]').click();
        const pillOf = text => [...document.querySelectorAll('#toast > .nb:not(.mo-ghost)')].find(t => t.textContent.includes(text));
        await waitFor(() => !!pillOf('Discarded the unsaved changes to store.go'), 8000);
        check('Discard drops the unsaved changes at once, asking nothing, with an Undo', [!!q('.cf-dialog'), f.model.getValue() === disk, f.dirty(), !!pillOf('Discarded the unsaved changes to store.go').querySelector('.nb-undo')], [false, true, false, true]);
        pillOf('Discarded the unsaved changes to store.go').querySelector('.nb-undo').click();
        await waitFor(() => f.dirty(), 3000);
        check('its Undo puts them back, unsaved', [f.model.getValue() === edited, f.dirty()], [true, true]);
        await f.discard();
      }
      {
        // a revert over unsaved edits goes at once, asking nothing, saving them with it; its Undo puts
        // back the file on disk as it was saved and the edits in the editor, unsaved again
        const path = SPACE + '/api/store.go', rel = 'api/store.go';
        await CB.groups.open(path, { kind: 'review', preview: true, focus: true });
        const t = CB.review.list().find(x => x.path === path), f = await CB.files.get(path);
        await waitFor(diffsDone, 30000);
        const disk = B3FILES[rel], savesWas = SAVES.length;
        f.model.applyEdits([{ range: new monaco.Range(40, 1, 40, 1), text: '// mine\n' }]);
        const edited = f.model.getValue();
        // the diff of the edited model: a diff editor keeps its last result while it computes the next,
        // so diffsDone holds at once on the one from before the edit, and a revert of a stale diff is
        // refused ("The diff is being updated"); the tab says it is loading until its diff is fresh
        await waitFor(() => diffsDone() && !t.state().loading, 30000);
        const pill = text => qa('#toast > .nb:not(.mo-ghost)').find(e => words(e.querySelector('.nb-t')) === text);
        await Promise.race([t.revert(0), sleep(3000)]);
        const asked = !!q('.cf-dialog');
        if (asked) q('.cf-dialog .cf-cancel').click();
        const said = 'Reverted the change and saved store.go with its unsaved changes';
        await until(() => !!pill(said), 3000);
        check('a revert over unsaved edits asks nothing: it saves the file reverted, the edits with it, with an Undo',
          [asked, SAVES.slice(savesWas), B3FILES[rel] !== disk && B3FILES[rel].includes('// mine'), f.dirty(), !!pill(said)], [false, [rel], true, false, true]);
        if (pill(said)) pill(said).querySelector('.nb-undo').click();
        await until(() => B3FILES[rel] === disk && f.dirty(), 3000);
        check('its Undo puts the file on disk back as it was saved, and the edits in the editor, unsaved again',
          [B3FILES[rel] === disk, f.model.getValue() === edited, f.dirty()], [true, true, true]);
        await f.discard();
      }
      {
        // a comment box closed with text typed in it goes at once, asking nothing; its Undo opens it
        // again as it was: the review tab's box, and the box floating over a file's editor
        const path = SPACE + '/api/store.go', said = 'Closed the comment you were writing';
        const pill = () => qa('#toast > .nb:not(.mo-ghost)').find(e => words(e.querySelector('.nb-t')) === said);
        const typeIn = (ta, text) => { ta.value = text; ta.dispatchEvent(new Event('input', { bubbles: true })); };
        await CB.groups.open(path, { kind: 'review', preview: true, focus: true });
        const t = CB.review.list().find(x => x.path === path);
        await waitFor(diffsDone, 30000);
        const box = () => qa('.cb-review .cb-cm-edit').find(e => e.isConnected && e.getClientRects().length);
        t.goTo(0);
        t.comment();
        await until(() => !!box(), 5000);
        if (box()) typeIn(box().querySelector('textarea'), 'Why this line?');
        if (box()) box().querySelector('[data-c="cancel"]').click();
        await sleep(100);
        const asked = !!q('.cf-dialog');
        if (asked) q('.cf-dialog .cf-cancel').click();
        await until(() => !!pill(), 3000);
        check('the review tab\'s comment box with text typed: Cancel closes it at once, asking nothing, with an Undo', [asked, !!box(), !!pill()], [false, false, true]);
        if (pill()) pill().querySelector('.nb-undo').click();
        await until(() => !!box(), 3000);
        check('its Undo opens the box again, its text in it', box() ? box().querySelector('textarea').value : null, 'Why this line?');
        if (box()) { typeIn(box().querySelector('textarea'), ''); box().querySelector('[data-c="cancel"]').click(); }
        await until(() => !pill(), 8000, false);

        await CB.groups.open(path, { kind: 'file', focus: true });
        const ed = CB.groups.activeEditor();
        ed.setPosition({ lineNumber: 1, column: 1 });
        const floatBox = () => qa('[role="dialog"][aria-label="Review comment"]').find(e => e.isConnected);
        CB.reviews.commentInEditor(ed);
        await until(() => !!floatBox(), 5000);
        if (floatBox()) typeIn(floatBox().querySelector('textarea'), 'And this?');
        if (floatBox()) floatBox().querySelector('[data-c="cancel"]').click();
        await sleep(100);
        const asked2 = !!q('.cf-dialog');
        if (asked2) q('.cf-dialog .cf-cancel').click();
        await until(() => !!pill(), 3000);
        check('the box floating over a file\'s editor, with text typed: Cancel closes it at once, asking nothing, with an Undo', [asked2, !!floatBox(), !!pill()], [false, false, true]);
        if (pill()) pill().querySelector('.nb-undo').click();
        await until(() => !!floatBox(), 3000);
        check('its Undo floats the box again, its text in it', floatBox() ? floatBox().querySelector('textarea').value : null, 'And this?');
        if (floatBox()) { typeIn(floatBox().querySelector('textarea'), ''); floatBox().querySelector('[data-c="cancel"]').click(); }
      }
      {
        // Send to Claude Code with no claude session in the workspace starts one and sends, asking
        // nothing; a start that fails is a failure with Try again, nothing sent; a send to the one it
        // started that fails says the session runs and the change was not sent
        const realFetch = window.fetch, term = { newSession: CB.term.newSession, show: CB.term.show }, realFail = CB.notify.fail;
        const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
        const fails = [], pasted = [];
        let pasteAnswer = [200, { ok: true }], starts = 0, startOk = false;
        window.fetch = async (url, o = {}) => {
          const u = new URL(String(url), location.href), method = String(o.method || 'GET').toUpperCase();
          if (u.pathname === '/api/sessions' && method === 'GET') return json([]);
          if (u.pathname === '/api/sessions/paste') { pasted.push(JSON.parse(o.body).name); return json(pasteAnswer[1], pasteAnswer[0]); }
          return realFetch(url, o);
        };
        CB.term.newSession = async (kind, opts = {}) => { starts++; if (startOk) return 'claude-9'; if (opts.failed) opts.failed('the server is down'); return null; };
        CB.term.show = async () => {};
        CB.notify.fail = o => { fails.push(o); return { close() {}, forget() {}, gone: new Promise(() => {}) }; };
        const where = SPACE.split('/').pop();
        const send = () => Promise.race([CB.claude.sendChange({ path: SPACE + '/api/store.go', workspace: SPACE, from: 1, to: 1, diff: '-a\n+b' }), sleep(3000).then(() => 'hung')]);
        const asked = () => { const c = q('.cf-dialog'); if (c) c.querySelector('.cf-cancel').click(); return !!c; };
        try {
          await send();
          check('no Claude Code session: it starts one, asking nothing; a start that fails is a failure with Try again, nothing sent',
            [asked(), starts, fails.map(f => [f.text, f.also, typeof f.retry]), pasted],
            [false, 1, [[`Could not start Claude Code in ${where}: the server is down`, 'The change was not sent.', 'function']], []]);
          startOk = true;
          const again = fails[0] && fails[0].retry;
          fails.length = 0;
          if (again) await Promise.race([again(), sleep(3000)]);
          check('its Try again starts one and sends the change to it', [starts, pasted, fails.length], [2, ['claude-9'], 0]);
          pasteAnswer = [409, { reason: 'mode' }];
          pasted.length = 0;
          await send();
          check('started, but the send fails: a failure says the session runs and the change was not sent, with no Try again',
            [asked(), pasted, fails.map(f => [f.text, /is in a tmux mode: nothing was sent\.$/.test(f.also), !!f.retry])],
            [false, ['claude-9'], [[`Claude Code is running in ${where}, but the change was not sent`, true, false]]]);
        } catch (err) { check('Send to Claude Code with no session threw nothing', String(err && err.message), ''); }
        CB.term.newSession = term.newSession;
        CB.term.show = term.show;
        CB.notify.fail = realFail;
        window.fetch = realFetch;
      }
      {
        // a switch away from a project with unsaved edits asks nothing: their drafts are written at
        // once and their models stay, for the project's tabs to show again; its clean models go
        // two files no tab holds, loaded again as the other project's
        const free = Array.from({ length: 10 }, (_, i) => `${SPACE}/api/handler_number_${i + 1}.go`).filter(p => { const f = CB.files.peek(p); return !f || (!f.refs && !f.dirty()); });
        const [dirtyPath, cleanPath] = free;
        for (const p of [dirtyPath, cleanPath]) if (CB.files.peek(p)) CB.files.peek(p).dispose();
        const d = await CB.files.get(dirtyPath, { pid: 'elsewhere' }), c = await CB.files.get(cleanPath, { pid: 'elsewhere' });
        d.model.applyEdits([{ range: new monaco.Range(1, 1, 1, 1), text: '// away\n' }]);
        const putsWas = CALLS.filter(x => x.startsWith('PUT /api/drafts?project=elsewhere')).length;
        const out = await Promise.race([CB.files.disposeProject('elsewhere'), sleep(3000).then(() => 'waiting')]);
        const asked = !!q('.cf-dialog');
        if (asked) q('.cf-dialog .cf-cancel').click();
        await until(() => CALLS.filter(x => x.startsWith('PUT /api/drafts?project=elsewhere')).length > putsWas, 3000, false);
        check('switching away with unsaved edits asks nothing: the draft is written, that model stays unsaved, the clean one goes',
          [asked, out, CALLS.filter(x => x.startsWith('PUT /api/drafts?project=elsewhere')).length > putsWas, !!CB.files.peek(dirtyPath) && d.dirty(), !!CB.files.peek(cleanPath)],
          [false, false, true, true, false]);
        // the switch waits on no draft write: with the server not answering the PUT, it answers at once,
        // so a workspace tab picked meanwhile is read against the project the switch goes to
        const realFetch = window.fetch; let release = null; const held = new Promise(r => { release = r; });
        window.fetch = (url, o = {}) => (/\/api\/drafts\?/.test(String(url)) && String(o.method).toUpperCase() === 'PUT' ? held.then(() => realFetch(url, o)) : realFetch(url, o));
        try {
          d.model.applyEdits([{ range: new monaco.Range(1, 1, 1, 1), text: '// again\n' }]);
          const slow = await Promise.race([CB.files.disposeProject('elsewhere'), sleep(0).then(() => 'waiting')]);
          check('a switch away waits on no draft write: with the PUT unanswered it answers at once, the edited model kept', [slow, !!CB.files.peek(dirtyPath) && d.dirty()], [false, true]);
        } finally { window.fetch = realFetch; release(); }
        await d.discard();
        d.dispose();
      }
      check('no script error', ERRORS, []);
    } catch (err) {
      OUT.error = String((err && err.stack) || err);
    }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    q('#out').textContent = JSON.stringify(OUT);
  });
})();
