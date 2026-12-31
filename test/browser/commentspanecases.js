'use strict';
// commentspanecases.js: the browser test of the Comments pane, run in commentspane.html (run.mjs).
// The pane (D39, D42) at 404px: Drafts | Open | Resolved with their counts; a fold line per round in
// each tab, which folds in place and stays as left; the shared comment rows, Needs you first, the bot
// on an agent's, a draft left out struck; the strip's badge; the header's primary; J / K over rows
// and round lines, Enter opening a row in place with its code line, words and actions, Esc closing
// it; O showing it in the review diff; Space leaving a draft out; the row's ⋯ and a right click
// opening the same menu; E editing in the diff and giving the keys back; [ ] stepping the tabs; a
// queued round's line with Send now, Edit and Cancel round; the reply box, R and ⌘↵; X resolving
// into Resolved; ⌫ discarding with Undo; the round line's bar opening the round in Rounds; docked
// bottom and maximized the comment picked beside the list, nothing off the edge; Edit taking a
// queued round back. It writes {cases: [{label, ok, got, want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  // views draw once a frame (CB.draws, perf r33) and headless draws no frame: each look comes after
  // the frame's drawing, as in the browser
  const frame = () => { if (window.CB && CB.draws) CB.draws.flush(); };
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while ((frame(), !fn())) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(50); } frame(); return true; }
  const q = s => document.querySelector(s);
  const qa = s => [...document.querySelectorAll(s)];
  const words = el => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
  const pane = () => q('.cm-pane');
  const rows = () => qa('.cm-pane .cm-body .pa-cr').filter(r => r.offsetParent).map(r => r.dataset.id);
  const row = id => q(`.cm-pane .pa-cr[data-id="${id}"]`);
  const outRows = () => qa('.cm-pane .pa-cr.out').map(r => r.dataset.id);
  const tabs = () => qa('.cm-pane .tp-tab').map(t => [words(t), t.getAttribute('aria-selected')]);
  const fold = id => q(`.cm-pane .pa-rf[data-fold="${id}"]`);
  const key = (k, more = {}) => (pane().contains(document.activeElement) ? document.activeElement : pane()).dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...more }));
  const picked = () => { const r = document.activeElement && document.activeElement.closest('.pa-cr'); return r ? r.dataset.id : ''; };
  // w132c, w132d: a row shown its ⋯ by focus (hover's stand-in: a page cannot hover) keeps the lines it
  // has at rest, its words on the first; its state word inside the row and clear of the ⋯ (their boxes
  // do not meet); what is wrong, or [] (focus is left on the row)
  const shownKeeps = async id => {
    const cr = row(id).querySelector('.tp-cr'), ev = row(id).querySelector('.tp-ev'), more = row(id).querySelector('.pa-more');
    const under = () => { const ps = [...cr.children].filter(e => getComputedStyle(e).display !== 'none'), top = ps[0].getBoundingClientRect().top; return ps.filter(e => e.getBoundingClientRect().top > top + 4).map(e => e.className.split(' ')[0]).join(',') || 'one line'; };
    cr.blur();
    await CB.pane.tagsSettled();
    const rest = under();
    cr.focus({ preventScroll: true });
    await CB.pane.tagsSettled();
    const shown = under(), bad = [];
    if (!cr.matches(':focus-visible') || getComputedStyle(more).display === 'none') bad.push('no ⋯');
    if (shown !== rest) bad.push(`at rest ${rest} under, shown the ⋯ ${shown}`);
    if (/tp-tx/.test(shown)) bad.push('its words off the first line');
    if (ev) {
      const rg = document.createRange();
      rg.selectNodeContents(ev);
      const e = rg.getBoundingClientRect(), m = more.getBoundingClientRect(), b = cr.getBoundingClientRect();
      if (e.right > m.left + 0.5 && e.left < m.right && e.bottom > m.top + 0.5 && e.top < m.bottom - 0.5) bad.push(`its word ${(e.right - m.left).toFixed(1)}px under the ⋯`);
      if (e.right > b.right - parseFloat(getComputedStyle(cr).paddingRight) + 0.5) bad.push('its word past the row');
    }
    return bad.length ? [`${id}: ${bad.join('; ')}`] : [];
  };
  // dockTo sizes the docked right slot as a drag of its edge does (layoutSizes), the pane at most w
  const dockTo = async w => {
    want.right = w;
    layoutSizes('right');
    pane().style.maxWidth = w + 'px';
    await until(() => { dispatchEvent(new Event('resize')); return Math.abs(Math.round(pane().getBoundingClientRect().width) - w) <= 30; }, 3000, `the pane docked at ${w}`);
  };
  const paneTo = async w => {
    const tierNow = () => { const b = pane().getBoundingClientRect(); return CB.pane.util.tierOf(b.width, b.height); };
    pane().style.maxWidth = w ? w + 'px' : '';
    await until(() => { dispatchEvent(new Event('resize')); const b = Math.round(pane().getBoundingClientRect().width); return (w ? b <= w : b > 300) && pane().dataset.tier === tierNow(); }, 3000, `the pane at ${w || 'its own width'}`);
  };
  const menu = () => qa('.cb-menu .cb-mi').map(m => [words(m.querySelector('.cb-mlabel')), words(m.querySelector('.cb-mkbd'))]);
  const width = async w => { setRightWidth(w); dispatchEvent(new Event('resize')); await sleep(400); };
  const spill = () => {
    const pr = pane().getBoundingClientRect();
    return qa('.cm-pane *').filter(el => el.offsetParent).filter(el => { const r = el.getBoundingClientRect(); return r.width > 0 && (r.right > pr.right + 1 || r.left < pr.left - 1); }).map(el => String(el.className || el.tagName)).slice(0, 5);
  };
  const posted = route => POSTS.filter(([k]) => k === route).map(([, b]) => b);
  const lineAt = rel => {
    const ed = monaco.editor.getEditors().find(e => e.getModel() && e.getModel().uri.scheme !== 'cb-base' && e.getModel().uri.path.endsWith('/' + rel) && e.getPosition());
    return ed ? ed.getPosition().lineNumber : 0;
  };
  addEventListener('DOMContentLoaded', async () => {
    try {
      const { SPACE } = ROUNDS;
      await until(() => READY && S.pid === 'acme-12' && !!CB.reviews.state(SPACE));
      CB.panes.show('comments', 'test');
      await until(() => rows().length === 5);
      if (WIDE) {
        const held = async name => { dispatchEvent(new Event('resize')); await sleep(400); check(wide.label(name), wide.cut(pane()), []); };
        CB.panes.maximize('right', true);
        await until(() => { dispatchEvent(new Event('resize')); return pane().dataset.tier === 'wide' && !!q('.cm-pane .cm-band'); }, 5000);
        const bts = () => qa('.cm-pane .cm-band .cm-bt');
        for (let i = 0; i < bts().length; i++) { const name = words(bts()[i]).replace(/^\d+\s*/, ''); bts()[i].click(); await held(`Comments, ${name}`); }
        bts()[0].click();
        await sleep(200);
        {
          const tg = { id: 'tgw', file: 'deploy/monitoring/alerts-config-production.yaml', side: 'new', start: 120, end: 120, anchor: '// line 120', body: 'Bot: **Disagreement** · rules (worker .claude/rules/testing.md)\nTable-driven tests are the rule here.', status: 'draft', round: 0, created: new Date().toISOString(), updated: new Date().toISOString() };
          REVIEW.comments.push(tg);
          await CB.reviews.load(ROUNDS.SPACE);
          await until(() => !!q('.cm-pane .pa-cr[data-id="tgw"]'), 3000);
          const pls = qa('.cm-pane .cm-body .pa-pl').filter(p => p.offsetParent), w = pls.map(p => Math.round(p.getBoundingClientRect().width));
          check('maximized, the place column is the longest place, at most 380px, no name cut; the tag shows whole',
            [Math.max(...w) <= 380, new Set(w).size, pls.every(p => p.querySelector('.f').scrollWidth <= p.querySelector('.f').clientWidth + 1), q('.cm-pane .pa-cr[data-id="tgw"] .pa-tag').innerText.trim()],
            [true, 1, true, 'Disagreement · rules (worker .claude/rules/testing.md)']);
          check('w133c: a comment\'s place shows its tooltip in the app popover', await tipEach('.cm-pane .cm-body .pa-pl'), [true, []]);
          REVIEW.comments.splice(REVIEW.comments.indexOf(tg), 1);
          await CB.reviews.load(ROUNDS.SPACE);
          await until(() => !q('.cm-pane .pa-cr[data-id="tgw"]'), 3000);
        }
        check('maximized, the rows take the pane\'s width (N-P4)', [Math.round(q('.cm-pane .cm-body').getBoundingClientRect().width) >= Math.round(pane().getBoundingClientRect().width) - 2, Math.round(pane().getBoundingClientRect().width) > 2000], [true, true]);
        // a click on a row goes to the editor and restores the pane: held here, so the open row shows maximized
        const openWas = CB.reviews.open, revealWas = CB.pane.reveal;
        CB.reviews.open = () => Promise.resolve(true);
        CB.pane.reveal = go => go();
        row('b').querySelector('.tp-cr').click();
        await until(() => !!row('b').querySelector('.tp-crx'), 3000);
        await held('Comments, a row opened');
        check('opened, the comment says its tag in its own first line: the row\'s chip is not drawn twice', [...document.querySelectorAll('.cm-pane .pa-cr[data-open] .pa-tag')].filter(t => t.getClientRects().length).length, 0);
        check('an open row keeps its ⋯, and its last cell stops short of it', [parseFloat(getComputedStyle(row('b').querySelector('.tp-cr')).paddingRight) >= 30, parseFloat(getComputedStyle(row('a').querySelector('.tp-cr')).paddingRight) < 30], [true, true]);
        { const box = row('b').querySelector('.tp-crx .cm-words'); box.classList.add('cm-md');
          box.append(mdCommentFragment('Callers:\n\n| Caller | status | from | to | What it exports today | What it should export |\n|---|---|---|---|---|---|\n| `InvoicesPage.handleExportClick` | yes | yes | yes | the filtered month, in the order the list shows | the same, streamed a page at a time |\n| `ReportsPage.monthlySummaryExport` | no | yes | yes | zero rows, because an empty status matches nothing | every status for the month |'));
          const tb = box.querySelector('table'), yes = [...tb.querySelectorAll('td')].find(td => td.textContent.trim() === 'yes'), wasW = box.style.width; box.style.width = '420px';
          check('a table in an opened comment scrolls in its own box at a narrow width: never wider than the comment, a short word on one line, head left like its cells',
            [getComputedStyle(tb).display, tb.getBoundingClientRect().right <= box.getBoundingClientRect().right + 1, tb.scrollWidth > tb.clientWidth, (() => { const r = document.createRange(); r.selectNodeContents(yes); return r.getClientRects().length; })() === 1, getComputedStyle(tb.querySelector('th')).textAlign], ['block', true, true, true, 'left']);
          box.style.width = wasW; tb.remove(); }
        CB.reviews.open = openWas; CB.pane.reveal = revealWas;
        return;
      }
      await width(404);
      check('three tabs with their counts, opening on Drafts while there are any', tabs(), [['Drafts5', 'true'], ['Open2', 'false'], ['Resolved0', 'false']]);
      if (!window.WIDE) await HEADFRAMES.run(check, q('.cm-pane'), 'Comments');
      await sleep(50);
      check('the list is one Tab stop, its first line (the fold of the round): no comment row is one until the arrows reach it',
        [qa('.cm-pane .cm-body .pa-cr > .tp-cr').filter(b => b.offsetParent && b.tabIndex === 0).length, qa('.cm-pane .cm-body .pa-cr > .tp-cr').filter(b => b.offsetParent && b.tabIndex === -1).length > 0,
          qa('.cm-pane summary').filter(x => x.offsetParent && x.tabIndex === 0).length], [0, true, 1]);
      check('where a comment is: the line number is its own part, never cut', qa('.cm-pane .cm-body .pa-pl > .n').filter(n => n.offsetParent).every(n => n.scrollWidth <= n.clientWidth + 1 && /^:\d/.test(n.textContent)), true);
      check('the drafts sit under the line of the round being written, which says where they go', [words(fold('d').querySelector('summary > b')), words(fold('d').querySelector('summary .m')), words(fold('d').querySelector('summary .pa-q')), fold('d').open, fold('d').querySelector('summary .pa-g').dataset.st],
        ['Round 2', '4 going · 1 left out', 'to the agent ⌘↵', true, 'draft']);
      check('w133c: a round\'s line says where it is in the app popover', await tipEach('.cm-pane .pa-rf summary .m'), [true, []]);
      check('Needs you first, then by place; a sent comment is no draft; no triage headings', [rows(), qa('.cm-pane .cm-grp-h').length], [['b', 'a', 'd', 'c', 'e'], 0]);
      check('a row: its state glyph, where it is, its first words without the bot prefix, the bot on an agent\'s, edited by you',
        [row('b').querySelector('.pa-g').dataset.st, words(row('b').querySelector('.pa-pl')), words(row('b').querySelector('.tp-tx')), !!row('b').querySelector('.pa-av.bot'), !!row('a').querySelector('.pa-av'), words(row('c').querySelector('.tp-ev'))],
        ['draft', 'backoff.go:20', 'Why not a ticker?', true, false, 'edited']);
      check('the nit is left out: struck, and said so', [outRows(), words(row('e').querySelector('.tp-ev'))], [['e'], 'left out']);
      // w132c (Z6-21), w132d: a row not picked shows its ⋯ on hover or focus (pane.css: the same rule keeps
      // it room), on the room it keeps: the ⋯ is 34px at 4px from the right (comments.css), so the row
      // keeps 38 and its state word ends before the ⋯ begins (it ran 6px under it, the words' floor
      // holding it 13px further). Showing the ⋯ never changes the row's lines: from the pane's width
      // down to 228px, a row on one line stays on one, one with its end under keeps it under, the words
      // on the first line. Focus goes back where it was.
      {
        const back = document.activeElement, here = [], bad = [];
        for (const id of ['c', 'e']) here.push(...await shownKeeps(id));
        for (let w = 380; w >= 228; w -= 4) {
          await paneTo(w);
          for (const id of ['c', 'e']) for (const x of await shownKeeps(id)) bad.push(`${w}: ${x}`);
        }
        if (back && back.focus) back.focus({ preventScroll: true }); else document.activeElement.blur();
        await paneTo(0);
        check('w132c a row shown its ⋯ (hover, focus) keeps its state word clear of it', here, []);
        check('w132d shown its ⋯, a row keeps its lines and its words the first, from 380px down to 228', bad, []);
      }
      check('no foot, no key strip, no refresh button: the header chip owns the send', [qa('.cm-pane .cm-foot').length, qa('.cm-pane .cm-keys').length, qa('.cm-pane [data-act="scope"]').length], [0, 0, 0]);
      check('the Changes pane and its repos have no Submit button of their own', [qa('#viewChanges [data-act="submit"]').length, qa('#viewChanges .cv-rsub').length], [0, 0]);
      check('the strip badge counts the drafts, orange while one needs you', CB.panes.get('comments').count(), { n: 5, you: true, tip: '5 drafts · 2 need you' });
      check('at 404 nothing runs off the edge', spill(), []);
      await until(() => { dispatchEvent(new Event('resize')); return pane().dataset.tier === paneutil.tierOf(pane().getBoundingClientRect().width, pane().getBoundingClientRect().height); });
      check('the pane\'s tier is its own size\'s; its visual is one line: the rounds small, the newest round\'s bar and how far it is (queued: no fixed count)', [pane().dataset.tier === paneutil.tierOf(pane().getBoundingClientRect().width, pane().getBoundingClientRect().height), Math.round(q('.cm-pane .cm-vl').getBoundingClientRect().height), qa('.cm-pane .cm-vl b').length, !!q('.cm-pane .cm-vl .cm-vlb .pa-stack'), words(q('.cm-pane .cm-vl .pa-q')), /→/.test(q('.cm-pane .cm-vl').textContent), q('.cm-pane .cm-vl').scrollWidth <= q('.cm-pane .cm-vl').clientWidth + 1 || getComputedStyle(q('.cm-pane .cm-vl')).overflowX === 'hidden'],
        [true, 30, 0, true, 'Round 1 · queued', false, true]);
      check('w133c: the one line\'s round bar and how far it is show their tooltips in the app popover', await tipEach('.cm-pane .cm-vl [title], .cm-pane .cm-vlb'), [true, []]);
      check('no row carries a tooltip that repeats it', qa('.cm-pane .pa-row .tp-cr[title]').length, 0);
      check('its collapsed line counts the drafts', CB.pane.summaryOf('comments'), '5 drafts');

      const primary = CB.shell.primary.candidatesFor(CB.inventory.get(SPACE)).find(p => p.id === 'send-round');
      check('Z7-03: the header\'s send-round primary names what goes; with the ticket\'s session gone, the one press starts it with the round', [primary && primary.id, /^Start a session and send round \d+ · 4$/.test(primary && primary.label), primary && primary.consequence.endsWith('nothing reaches GitHub')], ['send-round', true, true]);
      { const it = CB.inventory.get(SPACE), live = { ...it, crew: { ...(it.crew || {}), session: 'acme-12-claude', pending: '', gone: false }, ticket: { ...(it.ticket || {}), sessions: [{ name: 'acme-12-claude' }] } };
        const p = CB.shell.primary.candidatesFor(live).find(x => x.id === 'send-round');
        check('with a session running it sends to it', /^Send round \d+ to agent · 4$/.test(p && p.label), true); }

      // A2-17: the chip counts what Send sends; the one left out is said in its tooltip alone
      await until(() => !!(CB.inventory.get(SPACE).draftsGoing));
      { const idle = { ...CB.inventory.get(SPACE), agentWorking: false, state: 'idle', crew: {} }, it = { ...idle, step: CB.inventory.stepFor(idle, CB.shell.primary.candidatesFor(idle)) }, chip = chiputil.chipOf(it, { now: Date.now(), primary }), sends = +((primary && primary.label) || '').split('· ').pop();
        check('the header chip\'s number is the number Send round sends; its tooltip ends "· 1 left out"', [it.draftsGoing, chip.word, sends, / · 1 left out$/.test(chip.tip), /left out/.test(chip.detail)],
          [{ all: 4, again: 0, out: 1 }, '4 comments', 4, true, false]); }

      // the chip's send is a hold (CB.notify): Undo sends nothing and the drafts stay drafts. The
      // hold's 5 s is the kind's (notifyutil.LIFE), lengthened here so the checks run inside it
      const lastPill = () => qa('#toast > .nb:not(.mo-ghost)').at(-1), undoBtn = () => q('#toast > .nb:not(.mo-ghost) .nb-undo');
      const undoSubmits = () => POSTS.filter(([k]) => k === 'POST /api/reviews/submit').length, draftsNow = () => (CB.shell.primary.candidatesFor(CB.inventory.get(SPACE)).find(p => p.id === 'send-round') || {}).label;
      const undoBefore = [undoSubmits(), draftsNow()], undoHold = notifyutil.LIFE.hold;
      notifyutil.LIFE.hold = 60000;
      const undoSending = CB.changes.sendRound(SPACE);
      await until(() => !!undoBtn() && !q('#toast').classList.contains('hidden'), 3000);
      check('clicking the chip\'s send shows one hold with Undo, and sends nothing yet', [words(lastPill().querySelector('.nb-t')), words(undoBtn().firstChild), undoSubmits() - undoBefore[0]], ['Sending round 2 to ACME-12\'s agent…', 'Undo', 0]);
      check('a second click while it is held is the same send', CB.changes.sendRound(SPACE) === undoSending, true);
      const heldStep = () => { const st = CB.inventory.stepFor({ ...CB.inventory.get(SPACE), agentWorking: false, state: 'idle', crew: {} }, CB.shell.primary.candidatesFor(CB.inventory.get(SPACE))); return [st.word, st.next, st.primary || '']; };
      check('held for Undo: every surface already reads sending, and the header offers no send', [CB.reviews.sending(SPACE), heldStep()], [{ round: 2 }, ['Working', 'Sending round 2', '']]);
      for (let i = 0; i < 5; i++) await CB.dash.refresh();
      check('held for Undo: five board reads leave the click\'s mark', [CB.reviews.sending(SPACE), heldStep()], [{ round: 2 }, ['Working', 'Sending round 2', '']]);
      undoBtn().click();
      const undone = await undoSending;
      await until(() => /^Not sent/.test(words(lastPill() && lastPill().querySelector('.nb-t'))), 3000);
      check('Undo leaves the drafts as drafts and nothing is sent', [undone, undoSubmits() - undoBefore[0], draftsNow() === undoBefore[1], words(lastPill().querySelector('.nb-t')), CB.reviews.sending(SPACE)], [null, 0, true, 'Not sent · its comments are drafts again', null]);

      // Z7-22: the Terminals pane's note mirrors the same hold: one clock, its Undo the bar's
      const startingWas = CB.term.starting, notes = [];
      CB.term.starting = (path, text, opts) => { notes.push([path, text]); if (text) notes.undo = opts && opts.undo; return !!text; };
      const inPane = CB.changes.sendRound(SPACE);
      await until(() => !!undoBtn(), 3000);
      const held = qa('#toast > .nb:not(.mo-ghost)').filter(p => p.querySelector('.rg')).length;
      check('Z7-22: the pane says Sending round 2…, and the bar has the one hold', [notes[0], held], [[SPACE, 'Sending round 2…'], 1]);
      notes.undo();
      check('Z7-22: the pane\'s Undo is the hold\'s: nothing sent, and the bar\'s hold goes with it', [await inPane, undoSubmits() - undoBefore[0], qa('#toast > .nb:not(.mo-ghost)').filter(p => p.querySelector('.rg')).length], [null, 0, 0]);
      CB.term.starting = startingWas;
      notifyutil.LIFE.hold = undoHold;

      // the round line folds in place, and stays as it was left
      fold('d').querySelector('summary').click();
      await until(() => !fold('d').open);
      await sleep(50);
      check('a folded round keeps the list one Tab stop: its line is a row the arrows reach, not a stop of its own',
        [qa('.cm-pane .cm-body summary, .cm-pane .cm-body .pa-cr > .tp-cr').filter(x => x.offsetParent && !x.closest('.tp-crx') && x.tabIndex === 0).length], [1]);
      await sleep(100);
      CB.commentsPane.render();
      check('a round line folds its rows in place and stays folded when the pane draws again', [fold('d').open, rows()], [false, []]);
      fold('d').querySelector('summary').click();
      await until(() => fold('d').open && rows().length === 5);

      // keys: J / K over round lines and rows, Enter opens in place, Esc closes
      pane().focus();
      key('j');
      check('J from nowhere lands on the round line', document.activeElement === fold('d').querySelector('summary'), true);
      key('j');
      check('then on its first row', picked(), 'b');
      const shown = [], openFile = CB.reviews.open;
      CB.reviews.open = (file, id, edit) => { shown.push([file.replace(SPACE + '/', ''), id, !!edit]); return Promise.resolve(true); };
      key('Enter');
      await until(() => !!row('b').querySelector('.tp-crx'));
      check('Enter goes to the comment\'s line in the editor: no button stands between', shown, [['api/backoff.go', 'b', false]]);
      await until(() => row('b').dataset.shape === 'full', 3000);
      check('with no diff drawing the comment, Enter opens the row in place full: its code line, its words, its meta, its actions with their keys',
        [row('b').dataset.shape, words(row('b').querySelector('.pa-snb .ln')), words(row('b').querySelector('.pa-snb code')), words(row('b').querySelector('.cm-words')), [...row('b').querySelectorAll('.cm-meta > span')].map(words), [...row('b').querySelectorAll('.tp-crx .tp-btn')].map(words), picked()],
        ['full', '20', '// line 20', 'bot Q: why not a ticker?', ['In the round', 'question', 'your decision', 'draft 1 of 5'], ['EditE', 'Leave outSpace', 'Discard⌫', 'Ask the agent'], 'b']);
      check('an open row at 404: nothing runs off the edge', spill(), []);
      key('Escape');
      await until(() => !row('b').querySelector('.tp-crx'));
      check('Esc closes the open row, the cursor staying on it', [!!row('b').querySelector('.tp-crx'), picked()], [false, 'b']);
      row('b').querySelector('.tp-cr').click();
      await until(() => !!row('b').querySelector('.tp-crx'));
      row('b').querySelector('.tp-cr').click();
      await until(() => !row('b').querySelector('.tp-crx'));
      check('a click does the same, and a click on the open row only closes it', shown.slice(1), [['api/backoff.go', 'b', false]]);
      CB.reviews.open = openFile;

      key('o');
      await until(() => lineAt('api/backoff.go') === 20, 30000);
      check('O shows the draft in the review diff at its lines', lineAt('api/backoff.go'), 20);
      await until(() => !!q('.cb-cm[data-id="b"] .cb-cm-draftrow'));
      check('its card says it goes with the round, its severity, its triage and which draft of how many', qa('.cb-cm[data-id="b"] .cb-cm-drafthead > span').map(words), ['In the round', 'question', 'your decision', 'draft 1 of 5']);
      // w127e: an agent's draft you did not edit keeps Use agent's words in its place, off, saying why
      check('its card has a tick for in or left out, Use agent\'s words off and Ask the agent', [q('.cb-cm[data-id="b"] .cb-cm-tick').getAttribute('aria-checked'), qa('.cb-cm[data-id="b"] .cb-cm-draftacts .cb-cm-btn').map(b => [words(b), b.disabled, b.disabled ? b.title : ''])],
        ['true', [['Use agent\'s words', true, 'You have not changed the agent\'s words'], ['Ask the agent', false, '']]]);
      const cardBox = q('.cb-cm[data-id="b"]').getBoundingClientRect(), actBox = q('.cb-cm[data-id="b"] .cb-cm-draftacts').getBoundingClientRect();
      check('in a narrow diff the card takes the gutter\'s width too and its buttons stay inside it', [cardBox.width >= 160 && cardBox.right <= q('.cb-review').getBoundingClientRect().right, actBox.right <= cardBox.right + 1, q('.cb-review').dataset.layout, q('.cb-rv-thread').style.left], [true, true, 'unified', '8px']);
      await until(() => picked() === 'b');
      check('the keyboard stays in the pane for the next J, the draft body wrapping', [picked(), getComputedStyle(q('.cb-cm[data-id="b"] .cb-cm-body')).whiteSpace !== 'nowrap'], ['b', true]);
      {
        // r23: a card's body drops its writer's prefix on its tag line ("sAI: Disagreement · product");
        // its words stay as written
        const c = { ...REVIEW.comments.find(x => x.id === 'b'), id: 'bp', body: 'sAI: Disagreement · product\nThe export reads rows twice.' };
        const card = CB.reviews.cardOf(c), first = card.querySelector('.cb-cm-body').textContent.trim();
        check('r23: the inline card leads with the tag line, not the writer\'s "sAI:"', [/^sAI:/.test(first), first.startsWith('Disagreement · product'), /reads rows twice/.test(first)], [false, true, true]);
      }

      // r16: the diff beside draws the comment, so the open row does not say it again
      const flashes = [];
      const flashSeen = new MutationObserver(recs => { for (const r of recs) if (r.target.classList.contains('cb-cm-flash')) flashes.push(r.target.dataset.id); });
      flashSeen.observe(document.body, { subtree: true, attributes: true, attributeFilter: ['class'] });
      key('Enter');
      await until(() => !!row('b').querySelector('.tp-crx') && flashes.includes('b'), 5000);
      await sleep(1500);
      const bodyShown = () => [...document.querySelectorAll('.cb-cm-body, .cm-pane .cm-words')].filter(el => el.getClientRects().length && /why not a ticker/.test(el.textContent)).length;
      check('while the diff draws the comment, Enter opens the row compact: no code line, no words, the meta and the actions, its keys kept',
        [row('b').dataset.shape, !!row('b').querySelector('.tp-crx .pa-snb'), !!row('b').querySelector('.tp-crx .cm-words'), [...row('b').querySelectorAll('.cm-meta > span')].map(words), row('b').querySelector('.cm-meta .cb-cm-tick').getAttribute('aria-checked'), [...row('b').querySelectorAll('.tp-crx .tp-btn')].map(words)],
        ['compact', false, false, ['In the round', 'question', 'your decision', 'draft 1 of 5'], 'true', ['EditE', 'Leave outSpace', 'Discard⌫', 'Ask the agent']]);
      check('the comment shows in the diff, flashed, its words drawn once on screen', [flashes.includes('b'), bodyShown()], [true, 1]);
      check('the row keeps its lead line', words(row('b').querySelector('.tp-cr .tp-tx')), 'Why not a ticker?');
      flashSeen.disconnect();
      CB.panes.maximize('right', true);
      await until(() => row('b').dataset.shape === 'full', 3000);
      check('maximized, the editor is covered: the open row shows the words', [row('b').dataset.shape, words(row('b').querySelector('.cm-words'))], ['full', 'bot Q: why not a ticker?']);
      CB.panes.maximize('right', false);
      await until(() => row('b').dataset.shape === 'compact', 3000);
      check('restored, it is compact again', row('b').dataset.shape, 'compact');
      key('Escape');
      await until(() => !row('b').querySelector('.tp-crx'));
      await until(() => picked() === 'b');

      key('j'); key('j');
      check('J walks on down the rows', picked(), 'd');
      key(' ');
      await until(() => outRows().includes('d'));
      check('Space leaves the draft picked out, saved on the server', [outRows(), posted('POST /api/reviews/comments/update').slice(-1)[0]], [['d', 'e'], { workspace: SPACE, id: 'd', out: true }]);
      check('the cursor stays on it', picked(), 'd');

      // the row's ⋯ and a right click: one menu
      row('e').querySelector('.pa-more').click();
      await until(() => menu().length > 0);
      const viaMore = menu();
      check('the row\'s ⋯ lists its actions with their keys', viaMore, [['Show in editor', 'O'], ['Edit', 'E'], ['Put back in', 'Space'], ['Copy link', ''], ['Discard', '⌫']]);
      qa('.cb-menu .cb-mi')[2].click();
      await until(() => !outRows().includes('e'));
      check('its item puts the draft back in', outRows(), ['d']);
      row('e').querySelector('.tp-cr').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 900, clientY: 300 }));
      await until(() => menu().length > 0);
      check('a right click opens the same menu', menu().map(m => m[0]), viaMore.map(m => (m[0] === 'Put back in' ? 'Leave out' : m[0])));
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await until(() => !q('.cb-menu'));

      row('a').querySelector('.tp-cr').focus();
      key('e');
      await until(() => qa('textarea').some(t => t.value === 'Refused sign-in reads failed, not cancelled'), 30000);
      check('E opens the draft editing in the review diff', qa('textarea').some(t => t.value === 'Refused sign-in reads failed, not cancelled'), true);
      const box = qa('textarea').find(t => t.value === 'Refused sign-in reads failed, not cancelled');
      box.focus();
      box.value = 'Refused sign-in reads failed, not cancelled.';
      box.dispatchEvent(new Event('input', { bubbles: true }));
      box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true, cancelable: true }));
      await until(() => picked() === 'a', 30000);
      check('saving the edit gives the keys back to the list, on the draft edited', picked(), 'a');
      key('j');
      check('J walks on from the draft edited', picked(), 'd');

      // Open: a queued round's line with its controls, a comment that asks you, the reply box
      key(']');
      await until(() => tabs()[1][1] === 'true');
      check('] steps to Open: the round\'s line says it is queued and holds its controls',
        [rows(), words(fold('r1').querySelector('summary > b')), /^queued (now|\d+[mh] ago|in \d+[mhd]|\w{3} \d\d:\d\d|\w{3} \d+) · goes when the agent is idle$/.test(words(fold('r1').querySelector('summary .m'))), qa('.cm-qa .tp-btn').map(words), !!fold('r1').querySelector('summary .cm-bar .pa-stack')],
        [['q1', 's1'], 'Round 1', true, ['Send now', 'Edit', 'Cancel round'], true]);
      check('a comment the agent answered and left open says answered (its move is yours); the round\'s state is on its line once, on no row', [row('s1').querySelector('.pa-g').dataset.st, words(row('s1').querySelector('.tp-ev')), words(row('q1').querySelector('.tp-ev'))], ['you', 'answered', '']);
      row('s1').querySelector('.tp-cr').click();
      await until(() => !!row('s1').querySelector('.tp-crx'));
      // w127e: what a sent comment cannot do keeps its place, off: Leave out, Discard and Ask the agent
      check('open, it shows the agent\'s answer, the reply box and its actions, those a sent comment cannot do off', [words(row('s1').querySelector('.cm-out')), words(row('s1').querySelector('.pa-rbox')), [...row('s1').querySelectorAll('.tp-crx .tp-btn')].map(b => [words(b), b.disabled])],
        ['It is per account so one account cannot use it all. Keep it?', 'Reply…R', [['ResolveX', false], ['Leave outSpace', true], ['Discard⌫', true], ['Ask the agent', true]]]);
      key('r');
      await until(() => !!row('s1').querySelector('[data-pa="reply-field"]'));
      let field = row('s1').querySelector('[data-pa="reply-field"]');
      check('R opens the reply box and takes the keys (R is Reply: nothing refreshes)', document.activeElement === field, true);
      // Esc closes the box and keeps what was typed: R opens it again with the words (Z6-07)
      field.value = 'Half-typed thought to keep';
      field.dispatchEvent(new Event('input', { bubbles: true }));
      field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      await until(() => !row('s1').querySelector('[data-pa="reply-field"]'));
      key('r');
      await until(() => !!row('s1').querySelector('[data-pa="reply-field"]'));
      check('Esc closes the reply box and keeps its words for its next opening', row('s1').querySelector('[data-pa="reply-field"]').value, 'Half-typed thought to keep');
      field = row('s1').querySelector('[data-pa="reply-field"]');
      field.value = 'Keep it, and say so in the plan.';
      field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true, cancelable: true }));
      await until(() => tabs()[0][0] === 'Drafts6');
      check('⌘↵ adds the reply as a draft at the same place', [posted('POST /api/reviews/comments').slice(-1)[0], tabs()[0][0]], [{ workspace: SPACE, file: 'api/store.go', side: 'new', start: 44, end: 44, anchor: '// line 44', body: 'Keep it, and say so in the plan.', replyTo: 's1' }, 'Drafts6']);
      // the reply shows under its thread till it goes, and its row in Drafts says what it answers (Z6-06)
      await until(() => !!row('s1') && !!row('s1').querySelector('.cm-rep'));
      check('the reply drafted shows under the thread it answers, saying when it goes', words(row('s1').querySelector('.cm-rep')), 'Keep it, and say so in the plan. draft · goes with the next round');
      const bar = fold('r1').querySelector('.cm-bar');
      check('the round line\'s bar is a picture, not a second button on the line: its counts are its label', [bar.tagName, bar.getAttribute('role'), !!bar.getAttribute('aria-label'), bar.title === bar.getAttribute('aria-label')], ['SPAN', 'img', true, true]);
      row('s1').querySelector('.tp-cr').focus();
      key('x');
      await until(() => tabs()[2][0] === 'Resolved1');
      check('X resolves it: it moves to Resolved, and Open says so', [posted('POST /api/reviews/comments/update').slice(-1)[0], tabs().map(t => t[0]), words(q('.cm-pane .cm-moved'))], [{ workspace: SPACE, id: 's1', status: 'resolved' }, ['Drafts6', 'Open1', 'Resolved1'], '1 fixed in round 1 moved to Resolved']);
      key(']');
      await until(() => tabs()[2][1] === 'true');
      check('Resolved has the same round line over it', [rows(), words(fold('r1').querySelector('summary > b')), words(row('s1').querySelector('.tp-ev'))], [['s1'], 'Round 1', 'fixed']);

      // discard: no question, Undo in the toast
      key('['); key('[');
      await until(() => tabs()[0][1] === 'true');
      const fresh = REVIEW.comments.find(c => c.body === 'Keep it, and say so in the plan.').id;
      check('in Drafts the reply says what it answers', [words(row(fresh).querySelector('.tp-tx')), row(fresh).querySelector('.tp-cr').title],
        ['Reply: Keep it, and say so in the plan.', `In reply to: ${paneutil.leadLine(REVIEW.comments.find(c => c.id === 's1').body).text}`]);
      row(fresh).querySelector('.tp-cr').focus();
      key('Backspace');
      await until(() => tabs()[0][0] === 'Drafts5');
      await until(() => !!undoBtn(), 3000);
      check('⌫ discards the draft with no question, offering Undo', [posted('POST /api/reviews/comments/delete').slice(-1)[0], !!q('.modal'), words(undoBtn().firstChild)], [{ workspace: SPACE, id: fresh }, false, 'Undo']);
      undoBtn().click();
      await until(() => tabs()[0][0] === 'Drafts6');
      check('Undo writes it again, still a reply to its thread', [tabs()[0][0], posted('POST /api/reviews/comments').slice(-1)[0].replyTo], ['Drafts6', 's1']);

      // wide: maximized and docked bottom. No detail column at any size: the editor is the detail
      CB.panes.maximize('right', true);
      dispatchEvent(new Event('resize'));
      await until(() => pane().dataset.tier === 'wide' && !!q('.cm-pane .cm-band'));
      const box2 = el => el.getBoundingClientRect();
      check('maximized: the three tabs are one bar across the top, each part its tab with its count, and the list has the width: no empty column',
        [qa('.cm-pane .cm-band .cm-bt').map(b => [words(b), b.getAttribute('aria-selected')]), qa('.cm-pane .tp-tabs').length, qa('.cm-pane .cm-det, .cm-pane .cm-ctx').length, !!q('.cm-pane .rd-conv'), Math.round(box2(q('.cm-pane .cm-body')).width) >= Math.min(1180, Math.round(box2(pane()).width)) - 2],
        [[['6 Drafts', 'true'], ['1 Open', 'false'], ['1 Resolved', 'false']], 0, 0, false, true]);
      const went = [], openFile2 = CB.reviews.open;
      CB.reviews.open = (file, id) => { went.push([file.replace(SPACE + '/', ''), id]); return Promise.resolve(true); };
      row('a').querySelector('.tp-cr').click();
      await until(() => !!row('a').querySelector('.tp-crx'));
      await sleep(300);
      check('maximized, a click on a row opens it in place full, the pane staying maximized: the editor it covers is not where it goes', [went, CB.panes.maximized('right'), row('a').dataset.shape, words(row('a').querySelector('.cm-words')), qa('.cm-pane .cm-det').length],
        [[], true, 'full', 'Refused sign-in reads failed, not cancelled', 0]);
      dispatchEvent(new Event('resize'));
      await until(() => pane().dataset.tier === 'wide' && !!q('.cm-pane .cm-ctx'));
      const also = qa('.cm-pane .cm-ctx .cm-also');
      check('beside the list, only while a comment is picked: the thread\'s history and its file\'s comments in line order, the picked one marked as the selection, with no code',
        [qa('.cm-pane .cm-ctx .tp-h').map(words)[0], words(q('.cm-pane .cm-ctx .cm-ev span:nth-child(2)')), also.map(a => +words(a.querySelector('.pa-pl')).slice(1)).every((n, i, all) => !i || all[i - 1] <= n), also.filter(a => a.classList.contains('sel')).map(a => a.dataset.cmGo), also.filter(a => a.classList.contains('sel'))[0].querySelector('.pa-g').dataset.st, qa('.cm-pane .cm-ctx code, .cm-pane .cm-ctx pre, .cm-pane .cm-ctx .cm-also[title]').length, box2(q('.cm-pane .cm-ctx')).left >= box2(q('.cm-body')).right - 1],
        ['This thread', 'You commented', true, ['a'], 'draft', 0, true]);
      const other = also.find(a => !a.classList.contains('sel')), otherId = other.dataset.cmGo;
      other.click();
      await until(() => CB.commentsPane.opened() === otherId);
      check('a click on one of the file\'s other comments goes to it: its tab, its row open full, the pane still maximized', [CB.commentsPane.opened(), row(otherId).dataset.shape, CB.panes.maximized('right'), went.length], [otherId, 'full', true, 0]);
      CB.reviews.open = openFile2;
      CB.panes.maximize('right', true);
      dispatchEvent(new Event('resize'));
      await until(() => pane().dataset.tier === 'wide' && !!q('.cm-pane .cm-band'));
      key('Escape');
      await until(() => !CB.commentsPane.opened());
      q('.cm-pane .cm-band [data-cm-tab="drafts"]').click();
      await until(() => q('.cm-pane .cm-band [data-cm-tab="drafts"]').getAttribute('aria-selected') === 'true');
      check('a part of the bar picks its tab; with no comment picked there is no column beside the list', [!!row('a'), qa('.cm-pane .cm-ctx').length], [true, 0]);
      check('maximized, nothing runs off the edge', spill(), []);
      CB.panes.maximize('right', false);
      dispatchEvent(new Event('resize'));
      await until(() => !q('.cm-pane .cm-band'));
      CB.dock.move('comments', 'bottom');
      CB.panes.show('comments');
      q('#sidebar').style.display = 'none';
      CB.panes.hide('right');
      dispatchEvent(new Event('resize'));
      await until(() => !!q('#bpanel .cm-pane') && pane().dataset.tier === 'short');
      const tb = box2(q('.cm-pane .tp-tabs'));
      check('docked bottom: the tabs stacked at the left, then the line over the list; no detail column', [Math.round(tb.width), getComputedStyle(q('.cm-pane .tp-tabs')).flexDirection, tb.right <= box2(q('.cm-body')).left + 1, !!q('.cm-pane .cm-lcol > .cm-vl'), qa('.cm-pane .cm-det, .cm-pane .cm-band').length], [132, 'column', true, true, 0]);
      const vl = box2(q('.cm-pane .cm-vl')), lc = box2(q('.cm-pane .cm-lcol'));
      check('the line is clipped to its column: nothing of it paints over a neighbour', [getComputedStyle(q('.cm-pane .cm-vl')).overflowX, vl.right <= lc.right + 1, qa('.cm-pane .cm-vl > *').every(x => box2(x).right <= lc.right + 1)], ['hidden', true, true]);
      check('docked bottom, nothing runs off the edge', spill(), []);
      // the bottom slot beside a tree and a right pane, on a laptop: 480 by 247
      const host = q('#bpanel'), was = host.style.cssText;
      host.style.cssText += ';width:480px;max-width:480px;height:280px;flex:none';
      dispatchEvent(new Event('resize'));
      await until(() => Math.round(box2(pane()).width) <= 480 && pane().dataset.tier === paneutil.tierOf(box2(pane()).width, box2(pane()).height));
      const vis = qa('.cm-pane .pa-row').filter(r => { const b = box2(r), l = box2(q('.cm-pane .cm-body')); return b.height > 0 && b.top >= l.top - 1 && b.bottom <= box2(pane()).bottom + 1; });
      check('at 480 wide the docked pane still shows its rows, in the layout its tier names', [pane().dataset.tier, vis.length >= 3, Math.round(box2(q('.cm-pane .cm-body')).width) >= 300, box2(q('.cm-pane .cm-body')).height > 120], ['short', true, true, true]);
      host.style.cssText += ';width:440px;max-width:440px';
      dispatchEvent(new Event('resize'));
      await until(() => pane().dataset.tier === 'medium');
      check('narrower than 480 it is a medium pane that is low: tabs as a row over the list, rows showing', [getComputedStyle(q('.cm-pane .tp-tabs')).flexDirection, Math.round(box2(q('.cm-pane .cm-body')).width) >= 400, box2(q('.cm-pane .cm-body')).height > 100], ['row', true, true]);
      host.style.cssText = was;
      q('#sidebar').style.display = '';
      CB.dock.move('comments', 'right');
      CB.panes.show('comments');
      dispatchEvent(new Event('resize'));
      await until(() => !!q('#rpanel .cm-pane') && pane().dataset.tier !== 'short');

      CB.commentsPane.tab('open');
      await until(() => !!q('.cm-qa [data-act="unqueue"]'));
      // Cancel round (notify-core): a hold with no question; the round's line leaves at once, and its
      // Undo puts it back with nothing sent
      const cancelHold = notifyutil.LIFE.hold;
      notifyutil.LIFE.hold = 60000;
      q('.cm-qa [data-act="cancel"]').click();
      await until(() => !fold('r1') && !!q('#toast > .nb:not(.mo-ghost) .nb-undo'), 3000);
      const cancelPill = qa('#toast > .nb:not(.mo-ghost)').at(-1);
      check('Cancel round asks nothing: a hold, the round\'s line off the list at once, nothing sent yet',
        [!!q('.modal'), !!fold('r1'), words(cancelPill.querySelector('.nb-t')), posted('POST /api/reviews/rounds/cancel')], [false, false, 'Cancelling round 1', []]);
      cancelPill.querySelector('.nb-undo').click();
      await until(() => !!fold('r1') && !!q('.cm-qa [data-act="unqueue"]'), 3000);
      check('its Undo puts the round\'s line back and sends nothing', [!!fold('r1'), posted('POST /api/reviews/rounds/cancel')], [true, []]);
      notifyutil.LIFE.hold = cancelHold;
      q('.cm-qa [data-act="unqueue"]').click();
      await until(() => tabs()[0][0] === 'Drafts8');
      check('Edit takes the queued round back: its comments are drafts again', [posted('POST /api/reviews/rounds/unqueue'), tabs().map(t => t[0])], [[{ workspace: SPACE, round: 1 }], ['Drafts8', 'Open0', 'Resolved0']]);
      q('.cm-pane .tp-tab').click();
      await until(() => tabs()[0][1] === 'true' && !!fold('d'));

      // ---- Send clicked: the round reads sending at once, here as in Rounds and the chip
      const plain = window.fetch; let release;
      window.fetch = (u, o) => (String(u).includes('/api/reviews/submit') ? new Promise(r => { release = () => r(plain(u, o)); }) : plain(u, o));
      // r5 #11: the round line's hint says its shortcut to a screen reader too
      const sendKeys = fold('d').querySelector('summary').getAttribute('aria-keyshortcuts');
      fold('d').querySelector('summary').focus();
      const going = CB.reviews.submit(SPACE, { verdict: 'changes' });
      await until(() => !!release && /^sending/.test(words(fold('d').querySelector('summary .m'))));
      check('the moment Send is clicked the round being drafted reads sending', [words(fold('d').querySelector('summary .m')), CB.reviews.sending(SPACE)], ['sending to the agent…', { round: 2 }]);
      release();
      await going;
      window.fetch = plain;
      await until(() => !CB.reviews.sending(SPACE));
      check('and the server\'s answer replaces it: nothing reads sending once the review is read again', [CB.reviews.sending(SPACE), /sending/.test(words(q('.cm-pane')))], [null, false]);
      {
        // r5 #6 and #11: after a send redraws the round line away, the keyboard is on the picked tab,
        // never the bare list; the list's own stop is named
        const pane = q('.cm-pane'), at = document.activeElement;
        check('r5 #6/#11: the round line names its shortcut (aria-keyshortcuts); after Send the keyboard stays in the pane on a control, not the bare list, which is a named region',
          [/^(Meta|Control)\+Enter$/.test(sendKeys || ''), pane.contains(at), at !== pane, at.matches('[data-cm-tab], summary, .tp-cr'), pane.getAttribute('role'), pane.getAttribute('aria-label')],
          [true, true, true, true, 'region', 'Comments']);
      }

      // ---- submitting a review: the chip's segment, and Submit Review… (the palette's and the pane's entry)
      const seg = () => document.querySelector('#wshead .sc [data-wh="primary"]');
      await until(() => !!seg());
      const cur = CB.shell.primary.current(SPACE);
      check('the header chip carries the workspace\'s one primary as its segment, whatever its step; this agent stopped, so the chip is red and its segment neutral (orange is only ever an ask of yours)', [seg().textContent === cur.label, seg().classList.contains('go'), [...document.querySelectorAll('.bp, .cseg.go')].filter(b => b.getClientRects().length).length, CB.crew.chip(SPACE).action.own, CB.crew.chip(SPACE).tone, CB.crew.chip(SPACE).word], [true, false, 0, true, 'fail', 'Agent stopped']);
      const submits = () => posted('POST /api/reviews/submit').length;
      CB.reviewMode.submit(SPACE);
      await until(() => !!document.querySelector('.modal.rv-submit .ok'));
      check('Submit Review… opens its dialog, the terminal left alone', [!!document.querySelector('.modal.rv-submit'), !!document.querySelector('.land-compose')], [true, false]);
      const dlg = () => document.querySelector('.modal.rv-submit'), okBtn = () => dlg().querySelector('.ok');
      const verdictNow = () => (([...dlg().querySelectorAll('input[name="rs-verdict"]')].find(r => r.checked) || {}).value || '');
      check('with comments to send the dialog opens on Request changes, its primary on', [verdictNow(), okBtn().disabled, okBtn().classList.contains('primary')], ['changes', false, true]);
      const mergedLine = () => { const el = dlg().querySelector('.rs-merged'); return [words(el), !!el.offsetParent]; };
      check('nothing of the ticket merged: the dialog says nothing of it', mergedLine(), ['', false]);
      const before = submits();
      // the server answers late (SUBMIT_HOLD): Cancel does nothing while the round is on its way (closing
      // it at once raced the answer: a dialog left open was read as the next one, the merged cases below
      // failing now and then). The round delivered, the dialog closes by itself to a toast that says it
      // went (changes.js send, r28/r29): nothing is left to Cancel.
      let answer;
      window.SUBMIT_HOLD = new Promise(r => { answer = r; });
      document.querySelector('.modal.rv-submit .ok').click();
      await until(() => submits() === before + 1);
      check('the dialog submits the review', submits(), before + 1);
      dlg().querySelector('.cancel').click();
      const heldOpen = !!dlg();
      answer();
      window.SUBMIT_HOLD = null;
      check('Cancel waits for the round\'s answer; the round delivered, the dialog closes by itself', [heldOpen, await until(() => !dlg())], [true, true]);

      // ---- FA2: a round on a ticket some of whose PRs merged says so, in warning ink, under the title
      const dashData = CB.dash.data, prOf = state => ({ pr: { url: 'https://example.test/acme/pull/1', state } });
      for (const [repos, want] of [
        [[prOf('MERGED'), prOf('OPEN')], ['1 of 2 PRs are merged. A new round reworks code that already shipped.', true]],
        [[prOf('MERGED')], ['The PR is merged. A new round reworks code that already shipped.', true]],
      ]) {
        CB.dash.data = () => ({ ...(dashData() || {}), tickets: [{ key: 'ACME-12', status: 'pr-open', repos }] });
        const was = dlg();
        CB.reviewMode.submit(SPACE);
        await until(() => !!dlg() && dlg() !== was && !!okBtn());
        const el = dlg().querySelector('.rs-merged'), title = dlg().querySelector('h2');
        check(`merged work (${repos.map(r => r.pr.state).join(', ')}): the dialog says so under its title, in warning ink, before a verdict is sent`,
          [...mergedLine(), getComputedStyle(el).color !== getComputedStyle(dlg().querySelector('.wm-lbl')).color, el.getBoundingClientRect().top > title.getBoundingClientRect().top, el.scrollWidth <= el.clientWidth + 1],
          [...want, true, true, true]);
        dlg().querySelector('.cancel').click();
        await until(() => !dlg());
      }
      CB.dash.data = dashData;

      // ---- A2-L27: nothing to send: no verdict is preselected, and an approval is never one keystroke away
      await until(() => !dlg());
      const kept = REVIEW.comments;
      REVIEW.comments = REVIEW.comments.map(c => ({ ...c, status: 'resolved' }));
      await CB.reviews.load(SPACE);
      const cmdEnter = () => dlg().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true, cancelable: true }));
      CB.reviewMode.submit(SPACE);
      await until(() => !!dlg() && !!okBtn());
      const quiet = submits();
      cmdEnter();
      okBtn().click();
      await new Promise(r => setTimeout(r, 150));
      check('with nothing to send no verdict is picked: the primary is neutral and off, and neither ⌘↵ nor a click submits', [verdictNow(), okBtn().disabled, okBtn().classList.contains('primary'), okBtn().title, submits() - quiet, getComputedStyle(okBtn()).backgroundColor === getComputedStyle(dlg().querySelector('.cancel')).backgroundColor || !/255, 1[0-9][0-9], 0\)/.test(getComputedStyle(okBtn()).backgroundColor), dlg().querySelector('.rs-scope').classList.contains('hidden'), okBtn().textContent], ['', true, false, 'Pick a verdict first', 0, true, true, 'Send round']);
      const approve = dlg().querySelector('input[name="rs-verdict"][value="approve"]');
      approve.click();
      await until(() => !okBtn().disabled);
      check('picking Approve turns the primary on, as Approve', [verdictNow(), okBtn().classList.contains('primary'), okBtn().textContent], ['approve', true, 'Approve']);
      dlg().querySelector('.cancel').click();
      await until(() => !dlg());
      CB.changes.submitDialog(SPACE, { verdict: 'approve' });
      await until(() => !!dlg() && !!okBtn());
      check('Approve asked for by name (the header\'s Approve) still opens on Approve', [verdictNow(), okBtn().disabled], ['approve', false]);
      dlg().querySelector('.cancel').click();
      await until(() => !dlg());
      REVIEW.comments = kept;
      await CB.reviews.load(SPACE);

      // ---- live findings: the tag line, a live round's moved comment, an unreachable server
      const iso = t => new Date(t).toISOString(), nowT = Date.now();
      REVIEW.comments.push({ id: 't1', file: 'api/store.go', side: 'new', start: 9, end: 9, anchor: '// line 9', body: 'Bot: Disagreement · support\n\nThe retry ceiling is a constant here; make it per account.', status: 'draft', round: 0, created: iso(nowT), updated: iso(nowT) });
      REVIEW.comments.push({ id: 'w1', file: 'api/store.go', side: 'new', start: 21, end: 21, anchor: '// line 21', body: 'Moved by the agent', status: 'outdated', round: 7, created: iso(nowT), updated: iso(nowT) });
      REVIEW.rounds.push({ n: 7, verdict: 'changes', submitted: iso(nowT - 60e3), comments: ['w1'], feedback: '', delivered: 'typed', deliveredAt: iso(nowT - 60e3) });
      await CB.reviews.load(SPACE);
      CB.commentsPane.tab('drafts');
      await until(() => !!row('t1'));
      check('a comment that opens with a tag line leads with its words; the tag is a chip after them', [words(row('t1').querySelector('.tp-tx')), words(row('t1').querySelector('.pa-tag'))], ['The retry ceiling is a constant here; make it per account.', 'Disagreement · support']);
      CB.commentsPane.tab('open');
      await until(() => !!row('w1'));
      check('a sent comment moved off its line reads working while its round is live, not outdated', words(row('w1').querySelector('.tp-ev')), 'working');
      const served = window.fetch;
      // the read must fail for the case to say anything: a poll already out answers a load with its own
      // read (review.js), so load until one of this case's reads was refused, then draw the pane
      let refused = 0;
      window.fetch = (url, opts) => (/\/api\/reviews(\?|$)/.test(String(url)) && !(opts && opts.method && opts.method !== 'GET') ? (refused++, Promise.reject(new TypeError('Failed to fetch'))) : served(url, opts));
      for (let i = 0; i < 20 && !refused; i++) await CB.reviews.load(SPACE, { maxAge: 0 }).catch(() => {});
      check('the unreachable server was asked', refused > 0, true);
      // comments.js draws a change on the next frame or, where none comes (as here), on its 100ms
      // timer (SOON_LATE): past that timer, whatever the refusal drew is on screen
      CB.draws.flush();
      await sleep(120);
      check('a server that cannot be reached: the rows read before stay, no empty state and no raw cause', [!!row('w1'), !!q('.cm-pane .pa-empty'), /failed to fetch/i.test(pane().textContent)], [true, false, false]);
      window.fetch = served;
      await CB.reviews.load(SPACE).catch(() => {});

      // a reviewer's words as typed: its tag prefix keeps its case, its Markdown is rendered once open (N-P5, N-P6)
      REVIEW.comments.push({ id: 'md1', file: 'api/store.go', side: 'new', start: 9, end: 9, anchor: '// line 9', body: 'bOT: **Disagreement** over the budget\n\n#### Why\n\nThe budget is `per account`.\n\n- one\n- two', status: 'submitted', round: 7, created: iso(nowT), updated: iso(nowT) });
      REVIEW.comments.push({ id: 'rs1', file: 'api/store.go', side: 'new', start: 15, end: 15, anchor: '// line 15', body: 'Settled', status: 'resolved', round: 7, created: iso(nowT), updated: iso(nowT), resolution: { did: 'Done.' } });
      REVIEW.rounds[REVIEW.rounds.length - 1].comments.push('md1', 'rs1');
      await CB.reviews.load(SPACE);
      CB.commentsPane.tab('open');
      await until(() => !!row('md1'));
      check('a row keeps the case of a reviewer\'s tag prefix', words(row('md1').querySelector('.tp-tx')).slice(0, 4), 'bOT:');
      const openHeld = CB.reviews.open;
      // no review tab of its file to draw it: the row opens full, with the words
      CB.reviews.open = () => Promise.resolve(false);
      row('md1').querySelector('.tp-cr').click();
      await until(() => !!row('md1').querySelector('.cm-words'), 3000);
      const md = row('md1').querySelector('.cm-words');
      check('opened, its Markdown is rendered: bold, a heading, code and a list, no asterisks or hash marks', [!!md.querySelector('strong'), words(md.querySelector('h4')), words(md.querySelector('code')), md.querySelectorAll('li').length, /[*#`]/.test(md.textContent)], [true, 'Why', 'per account', 2, false]);
      CB.commentsPane.tab('resolved');
      await until(() => !!row('rs1'));
      row('rs1').querySelector('.tp-cr').click();
      await until(() => !!row('rs1').querySelector('.tp-crx'), 3000);
      CB.reviews.open = openHeld;
      check('a resolved row offers what its menu does: Reopen and Reply, Leave out, Discard and Ask the agent off (A2-15, w127e)', [...row('rs1').querySelectorAll('.tp-crx .tp-btns .tp-btn')].map(b => [words(b).replace(/\s*(Space|[A-Z⌫↵⌘])$/, ''), b.disabled]),
        [['Reopen', false], ['Reply', false], ['Leave out', true], ['Discard', true], ['Ask the agent', true]]);

      // TA1: a tag line with its own punctuation is a chip, the row leads with the sentence; the place
      // column is as wide as the list's longest place, the line number never cut
      REVIEW.comments.push({ id: 'tg1', file: 'deploy/alerts-config.yaml', side: 'new', start: 120, end: 120, anchor: '// line 120', body: 'Bot: **Disagreement** · rules (worker .claude/rules/testing.md)\nTable-driven tests are the rule here.', status: 'submitted', round: 7, created: iso(nowT), updated: iso(nowT) });
      // TA2: what the agent did is rendered, as the comment is
      REVIEW.comments.push({ id: 'ans1', file: 'api/store.go', side: 'new', start: 30, end: 30, anchor: '// line 30', body: 'Retry on a 503', status: 'submitted', round: 7, created: iso(nowT), updated: iso(nowT), resolution: { did: 'Moved to `retry.go`; **done**' } });
      REVIEW.rounds[REVIEW.rounds.length - 1].comments.push('tg1', 'ans1');
      await CB.reviews.load(SPACE);
      CB.commentsPane.tab('open');
      await until(() => !!row('tg1') && !!row('ans1'));
      pane().style.maxWidth = '404px';
      await until(() => { dispatchEvent(new Event('resize')); return pane().getBoundingClientRect().width <= 404 && pane().dataset.tier === 'narrow'; }, 3000);
      await CB.pane.tagsSettled();
      const tg1Tag = row('tg1').querySelector('.pa-tag');
      check('a row leads with its sentence, the tag is a chip after it; narrow, the chip is the category alone, or its dot where the words have no room (r20)',
        [words(row('tg1').querySelector('.tp-tx')), tg1Tag.title, getComputedStyle(tg1Tag.querySelector('.r')).display, tg1Tag.classList.contains('pa-tag-dot-only') ? 'dot' : tg1Tag.innerText.trim()],
        ['Table-driven tests are the rule here.', 'Disagreement · rules (worker .claude/rules/testing.md)', 'none', 'dot']);
      {
        // r14fable-2: docked at 1280 (a pane of about 422px) a row's point keeps about 60% of the row;
        // the place and the tag give way, the word at the end is whole
        const was = REVIEW.comments.find(c => c.id === 'tg1');
        was.resolution = { did: 'Kept the table.' };
        await CB.reviews.load(SPACE);
        for (const w of [422, 380]) {
          pane().style.maxWidth = w + 'px';
          // the pane at its width and drawn for its tier (a tier crossed draws the list again), then the
          // chips' fit done (pane.js tagsSettled): a chip not fitted yet takes a gap the row has not got
          const tierNow = () => { const b = pane().getBoundingClientRect(); return CB.pane.util.tierOf(b.width, b.height); };
          await until(() => { dispatchEvent(new Event('resize')); return Math.round(pane().getBoundingClientRect().width) <= w && pane().dataset.tier === tierNow(); }, 3000);
          await CB.pane.tagsSettled();
          const r = row('tg1'), cr = r.querySelector('.tp-cr'), tx = r.querySelector('.tp-tx'), ev = r.querySelector('.tp-ev'), pr = pane().getBoundingClientRect();
          const cs = getComputedStyle(cr), inner = cr.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
          check(`docked at ${w}px a row's point keeps about 60% of the row; the place and tag give way, the end word whole and inside the pane`,
            [tx.clientWidth >= Math.floor(0.55 * inner), !!ev && ev.scrollWidth <= ev.clientWidth + 1, !!ev && ev.getBoundingClientRect().right <= pr.right + 0.5, r.querySelector('.pa-pl .n').scrollWidth <= r.querySelector('.pa-pl .n').clientWidth + 1], [true, true, true, true]);
          // r20fable-5: the file keeps its tail and line number whole, the column never under 12
          // characters; a tag chip that cannot show its words whole is dropped, never cut
          await CB.pane.tagsSettled();
          const pl = r.querySelector('.pa-pl'), ch = parseFloat(getComputedStyle(pl).fontSize) * 0.6, cut = el => el.scrollWidth > el.clientWidth + 1;
          const tags = qa('.cm-pane .cm-body .pa-tag').filter(t => !t.closest('[data-open]'));
          check(`docked at ${w}px a place keeps its name's tail and its line whole ("…g.yaml:120"), and no tag chip is cut`,
            [words(pl.querySelector('.ft')) + words(pl.querySelector('.n')), cut(pl.querySelector('.ft')) || cut(pl.querySelector('.n')), pl.getBoundingClientRect().width >= 11.5 * ch,
              tags.filter(t => getComputedStyle(t).display !== 'none' && !t.classList.contains('pa-tag-dot-only')).some(cut), tags.length > 0], ['g.yaml:120', false, true, false, true]);
        }
        // w132c, w132d: an agent's tagged row (its avatar, its tag, its word: pane.css's 50% floor), its
        // tag shown or gone, keeps its lines and its word clear of the ⋯ too, docked from 540px down
        {
          const back = document.activeElement, tg = REVIEW.comments.find(c => c.id === 'tg1'), bad = [];
          tg.author = 'reviewer-agent';
          await CB.reviews.load(SPACE);
          await until(() => row('tg1') && row('tg1').querySelector('.pa-av'), 3000, 'tg1 drawn as an agent\'s');
          const has = ['.pa-av', '.pa-tag', '.tp-ev'].map(k => !!row('tg1').querySelector(k)), rightWas = want.right, leftWas = CB.panes.visible('left') && CB.panes.active('left');
          // the left slot hidden so the window has room for the right one this wide (as the r20 case below)
          CB.panes.hide('left');
          for (let w = 540; w >= 400; w -= 4) {
            await dockTo(w);
            for (const x of await shownKeeps('tg1')) bad.push(`${w}: ${x}`);
          }
          if (leftWas) CB.panes.show(leftWas);
          want.right = rightWas;
          layoutSizes('right');
          for (let w = 380; w >= 228; w -= 8) {
            await paneTo(w);
            for (const x of await shownKeeps('tg1')) bad.push(`${w}: ${x}`);
          }
          if (back && back.focus) back.focus({ preventScroll: true }); else document.activeElement.blur();
          delete tg.author;
          await CB.reviews.load(SPACE);
          await until(() => row('tg1') && !row('tg1').querySelector('.pa-av'), 3000, 'tg1 drawn as before');
          check('w132c an agent\'s tagged row shown its ⋯ keeps its lines and its word clear of it, docked from 540px down to 228', [has, bad], [[true, true, true], []]);
        }
        // r20 ruling: a chip with no room for its words is its kind's colour dot, its words in its
        // tooltip and name; it goes only where even the dot has no room. Long names at 422 and at
        // 2560's docked 640: the dot or the words, never nothing.
        const longs = [['lg1', 'api/account_graph_resolver.go', 572, 'Bot: **Disagreement** · rules\nThe retry ceiling is a constant here; make it per account.'],
          ['lg2', 'api/service_retarget_test.go', 918, 'Bot: Question · architect\nWhy does the test wait on the clock?']];
        for (const [id, file, start, body] of longs) REVIEW.comments.push({ id, file, side: 'new', start, end: start, anchor: '// line ' + start, body, status: 'submitted', round: 7, created: iso(nowT), updated: iso(nowT) });
        REVIEW.rounds[REVIEW.rounds.length - 1].comments.push(...longs.map(l => l[0]));
        await CB.reviews.load(SPACE);
        await until(() => !!row('lg2'));
        const shown = t => { const cs = getComputedStyle(t); return cs.display === 'none' ? 'gone' : t.classList.contains('pa-tag-dot-only') ? 'dot' : t.scrollWidth > t.clientWidth + 1 ? 'cut' : 'words'; };
        // a max-width only narrows: the right slot is asked for each width, the left slot hidden so a
        // 1280 window has room for 640 beside the editor's minimum (layoutSizes fits the slots to it)
        const rightWas = want.right, leftWas = CB.panes.visible('left') && CB.panes.active('left');
        CB.panes.hide('left');
        for (const w of [422, 640]) {
          want.right = w; layoutSizes('right');
          pane().style.maxWidth = w + 'px';
          await until(() => { dispatchEvent(new Event('resize')); return Math.round(pane().getBoundingClientRect().width) <= w && Math.round(pane().getBoundingClientRect().width) > w - 30; }, 3000);
          const tag = id => row(id).querySelector('.pa-tag'), dot = id => tag(id).querySelector('.pa-tag-dot');
          await CB.pane.tagsSettled();
          // the dot is grey for a disagreement and a question alike: yellow waits, blue is the agent at work (Z6-19)
          check(`docked at ${w}px with long names each tag shows its words or its dot, grey, never nothing, and is named in full`,
            [['lg1', 'lg2'].map(id => ['words', 'dot'].includes(shown(tag(id)))), ['lg1', 'lg2'].map(id => [tag(id).getAttribute('aria-label'), tag(id).title]),
              getComputedStyle(dot('lg1')).backgroundColor, getComputedStyle(dot('lg2')).backgroundColor, dot('lg1').getBoundingClientRect().width > 0],
            [[true, true], [['Disagreement · rules', 'Disagreement · rules'], ['Question · architect', 'Question · architect']], 'rgb(107, 107, 107)', 'rgb(107, 107, 107)', true]);
        }
        want.right = 422; layoutSizes('right');
        pane().style.maxWidth = '422px';
        await until(() => { dispatchEvent(new Event('resize')); return Math.round(pane().getBoundingClientRect().width) <= 422 && Math.round(pane().getBoundingClientRect().width) > 392; }, 3000);
        await CB.pane.tagsSettled();
        check('at 422 the chips that cannot show their words are dots', ['lg1', 'lg2'].map(id => row(id).querySelector('.pa-tag').classList.contains('pa-tag-dot-only')), [true, true]);
        const rc = REVIEW.rounds[REVIEW.rounds.length - 1].comments;
        if (leftWas) CB.panes.show(leftWas);
        want.right = rightWas; layoutSizes('right');
        for (const id of ['lg1', 'lg2']) { REVIEW.comments.splice(REVIEW.comments.findIndex(c => c.id === id), 1); rc.splice(rc.indexOf(id), 1); }
        delete was.resolution;
        await CB.reviews.load(SPACE);
        pane().style.maxWidth = '404px';
        await until(() => { dispatchEvent(new Event('resize')); return pane().getBoundingClientRect().width <= 404; }, 3000);
      }
      {
        // MO-panes-2: the same list drawn again moves its rows: a comment that comes enters, one that
        // goes leaves as a ghost that closes; under reduced motion neither
        const rd = REVIEW.rounds[REVIEW.rounds.length - 1];
        CB.motion.reduced(false);
        REVIEW.comments.push({ id: 'mo1', file: 'api/store.go', side: 'new', start: 31, end: 31, anchor: '// line 31', body: 'One more', status: 'submitted', round: rd.n, created: iso(nowT), updated: iso(nowT) });
        rd.comments.push('mo1');
        await CB.reviews.load(SPACE);
        await until(() => !!row('mo1'), 3000);
        const came = row('mo1').getAnimations().length;
        const body = row('mo1').parentElement;
        REVIEW.comments.splice(REVIEW.comments.findIndex(c => c.id === 'mo1'), 1);
        rd.comments.splice(rd.comments.indexOf('mo1'), 1);
        await CB.reviews.load(SPACE);
        await until(() => !row('mo1') || row('mo1').classList.contains('mo-ghost'), 3000);
        const ghost = body.querySelector(':scope > .mo-ghost');
        check('a comment that comes enters, already in its place; one that goes leaves as a ghost no one can reach', [came >= 1, !!ghost && ghost.inert, !!ghost && ghost.getAnimations().length >= 1], [true, true, true]);
        document.getAnimations().forEach(a => a.finish());
        {
          // the first change after a tab is drawn moves too: a row opened pushes the rows under it
          CB.commentsPane.tab('resolved');
          await until(() => tabs().some(t => t[0].startsWith('Resolved') && t[1] === 'true'), 3000);
          CB.commentsPane.tab('open');
          await until(() => !!row('tg1'), 3000);
          const first = [...qa('.cm-pane .pa-rfb > .pa-cr[data-id]')].find(r => r.nextElementSibling && r.nextElementSibling.matches('.pa-cr[data-id]'));
          const next = first.nextElementSibling.dataset.id;
          first.querySelector('.tp-cr').click();
          await until(() => !!q(`.cm-pane .pa-cr[data-id="${first.dataset.id}"][data-open]`), 3000);
          check('right after a tab is drawn, a row opened moves the rows under it', q(`.cm-pane .pa-cr[data-id="${next}"]`).getAnimations().length >= 1, true);
          document.getAnimations().forEach(a => a.finish());
          q(`.cm-pane .pa-cr[data-id="${first.dataset.id}"] .tp-cr`).click();
          await until(() => !q(`.cm-pane .pa-cr[data-id="${first.dataset.id}"][data-open]`), 3000);
          document.getAnimations().forEach(a => a.finish());
        }
        CB.motion.reduced(true);
        REVIEW.comments.push({ id: 'mo2', file: 'api/store.go', side: 'new', start: 32, end: 32, anchor: '// line 32', body: 'And one more', status: 'submitted', round: rd.n, created: iso(nowT), updated: iso(nowT) });
        rd.comments.push('mo2');
        await CB.reviews.load(SPACE);
        await until(() => !!row('mo2'), 3000);
        check('under reduced motion it is just there', row('mo2').getAnimations().length, 0);
        REVIEW.comments.splice(REVIEW.comments.findIndex(c => c.id === 'mo2'), 1);
        rd.comments.splice(rd.comments.indexOf('mo2'), 1);
        await CB.reviews.load(SPACE);
        await until(() => !row('mo2'), 3000);
        CB.motion.reduced(null);
      }
      const places = () => qa('.cm-pane .cm-body .pa-pl').filter(p => p.offsetParent);
      check('the place column is as wide as its longest place, the same on every row, its line number never cut, the whole place its tooltip',
        [new Set(places().map(p => Math.round(p.getBoundingClientRect().width))).size, places().every(p => p.querySelector('.n').scrollWidth <= p.querySelector('.n').clientWidth + 1), row('tg1').querySelector('.pa-pl').title,
          Math.round(places()[0].getBoundingClientRect().width) <= Math.ceil(row('tg1').querySelector('.tp-cr').getBoundingClientRect().width * 0.34) + 1],
        [1, true, 'alerts-config.yaml:120', true]);
      const openHeld2 = CB.reviews.open;
      CB.reviews.open = () => Promise.resolve(true);
      row('ans1').querySelector('.tp-cr').click();
      await until(() => !!row('ans1').querySelector('.cm-out'), 3000);
      CB.reviews.open = openHeld2;
      { const out = row('ans1').querySelector('.cm-out');
        check('the agent\'s answer is rendered too', [words(out.querySelector('code')), words(out.querySelector('strong')), /[`*]/.test(out.textContent), !!out.querySelector('.pa-av.bot')], ['retry.go', 'done', false, true]); }
      row('ans1').querySelector('.tp-cr').click();
      await until(() => !row('ans1').hasAttribute('data-open'), 3000);
      pane().style.maxWidth = '';

      {
        await sleep(50);
        const targets = () => qa('.cm-pane .cm-body .pa-cr > .tp-cr, .cm-pane .cm-body .pa-rf > summary').filter(el => el.offsetParent), stop = () => targets().filter(el => el.tabIndex === 0);
        const before = [targets().length > 1, stop().length], first = stop()[0];
        first.focus();
        key(targets().indexOf(first) < targets().length - 1 ? 'ArrowDown' : 'ArrowUp'); // the stop may stand on the last line
        const moved = [stop().length, stop()[0] !== first, document.activeElement === stop()[0]];
        for (let n = 0; n < 8 && !document.activeElement.closest('.pa-cr'); n++) key('ArrowDown');
        const at = document.activeElement.closest('.pa-cr'), wasOpen = at && at.hasAttribute('data-open');
        key('Enter');
        await sleep(200);
        const now = at && row(at.dataset.id);
        check('G-25: the list of comments is one Tab stop; the arrows move the stop with the keyboard; Enter opens the row it is on', [before, moved, !!now && now.hasAttribute('data-open') !== wasOpen], [[true, 1], [1, true, true], true]);
      }
      // TA4: a round reads the same in Comments as in Rounds; the fold outside a round says what it holds;
      // the one-line visual never cuts its label
      {
        const T1 = Date.now() - 30 * 3600e3, isoT = t => new Date(t).toISOString();
        REVIEW.rounds.push({ n: 6, verdict: 'changes', submitted: isoT(T1), delivered: 'taken', deliveredAt: isoT(T1 + 25 * 3600e3), comments: ['tk1'], feedback: '' });
        REVIEW.comments.push({ id: 'tk1', file: 'api/store.go', side: 'new', start: 50, end: 50, anchor: 'x', body: 'A taken round.', status: 'submitted', round: 6, created: isoT(T1), updated: isoT(T1) },
          { id: 'out1', file: 'api/store.go', side: 'new', start: 60, end: 60, anchor: 'x', body: 'Sent with no round.', status: 'resolved', round: 0, created: isoT(T1), updated: isoT(T1) });
        await CB.reviews.load(SPACE);
        CB.commentsPane.tab('open');
        await until(() => !!fold('r6'), 3000);
        check('a round the agent took reads the time it was sent, as Rounds dates it', words(fold('r6').querySelector('summary .m')).startsWith('sent ' + paneutil.when(isoT(T1))), true);
        CB.commentsPane.tab('resolved');
        await until(() => !!fold('r0'), 3000);
        const outside = qa('.cm-pane .pa-rf').pop();
        check('a resolved comment sent with no round: the last Resolved fold reads Outside a round, a check, and what it holds',
          [words(outside.querySelector('summary b')), outside.querySelector('summary .pa-g').dataset.st, /^1 resolved/.test(words(outside.querySelector('summary .m')))], ['Outside a round', 'ok', true]);
        CB.commentsPane.tab('open');
        REVIEW.comments.splice(REVIEW.comments.findIndex(c => c.id === 'tk1'), 2);
        REVIEW.rounds.pop();
        const heldRounds = REVIEW.rounds, heldRound = REVIEW.round;
        REVIEW.rounds = Array.from({ length: 41 }, (_, i) => ({ n: i + 1, verdict: 'changes', submitted: isoT(Date.now() - (50 - i) * 3600e3), delivered: 'typed', deliveredAt: isoT(Date.now() - (50 - i) * 3600e3), comments: [], feedback: '' }));
        REVIEW.rounds[40].comments = ['m40'];
        REVIEW.comments.push({ id: 'm40', file: 'api/store.go', side: 'new', start: 70, end: 70, anchor: 'x', body: 'On the newest round.', status: 'submitted', round: 41, created: isoT(Date.now()), updated: isoT(Date.now()) });
        REVIEW.round = 42;
        await CB.reviews.load(SPACE);
        pane().style.maxWidth = '300px';
        await until(() => { dispatchEvent(new Event('resize')); return pane().getBoundingClientRect().width <= 300 && !!q('.cm-pane .cm-vl .pa-q'); }, 3000);
        await sleep(100);
        const lbl = q('.cm-pane .cm-vl .pa-q');
        check('with 41 rounds at 300px the one-line visual\'s label is whole', [lbl.scrollWidth <= lbl.clientWidth, lbl.getBoundingClientRect().right <= q('.cm-pane .cm-vl').getBoundingClientRect().right + 0.5, words(lbl)], [true, true, words(lbl)]);
        pane().style.maxWidth = '';
        REVIEW.rounds = heldRounds;
        REVIEW.round = heldRound;
        REVIEW.comments.splice(REVIEW.comments.findIndex(c => c.id === 'm40'), 1);
        await CB.reviews.load(SPACE);
        await sleep(200);
      }
      // G-25: several rounds, two folded: still one Tab stop, and the arrows reach a folded round's line
      {
        const isoT = t => new Date(t).toISOString(), t0 = Date.now();
        for (const n of [8, 9, 10]) {
          REVIEW.comments.push({ id: `g${n}`, file: 'api/store.go', side: 'new', start: 20 + n, end: 20 + n, anchor: `// line ${20 + n}`, body: `Round ${n} asks`, status: 'submitted', round: n, created: isoT(t0), updated: isoT(t0) });
          REVIEW.rounds.push({ n, verdict: 'changes', submitted: isoT(t0 - n * 1e3), comments: [`g${n}`], feedback: '', delivered: 'typed', deliveredAt: isoT(t0 - n * 1e3) });
        }
        await CB.reviews.load(SPACE);
        CB.commentsPane.tab('open');
        await until(() => !!row('g8') && !!row('g10'));
        const lines = () => qa('.cm-pane .cm-body .pa-rf > summary').filter(el => el.offsetParent);
        const folds = () => lines().map(el => el.parentElement);
        for (const d of folds()) if (!d.open) { d.querySelector('summary').click(); await until(() => d.open); }
        const shut = folds().filter(d => d.querySelector('.pa-cr')).slice(0, 2);
        for (const d of shut) { d.querySelector('summary').click(); await until(() => !d.open); }
        await sleep(80);
        const targets = () => qa('.cm-pane .cm-body .pa-cr > .tp-cr, .cm-pane .cm-body .pa-rf > summary').filter(el => el.offsetParent && !el.closest('.tp-crx'));
        const stops = () => targets().filter(el => el.tabIndex === 0);
        const first = [lines().length >= 3, shut.length, folds().some(d => d.open && d.querySelector('.pa-cr')), stops().length];
        targets()[0].focus();
        const seen = new Set([document.activeElement]), counts = [];
        for (let i = 0; i < targets().length + 2; i++) { key('ArrowDown'); seen.add(document.activeElement); counts.push(stops().length); }
        check('G-25: with several rounds and two of them folded the list is still one Tab stop; the arrows land on every line, a folded round\'s too, and the stop goes with them',
          [first, shut.every(d => seen.has(d.querySelector('summary'))), counts.every(c => c === 1), stops()[0] === document.activeElement],
          [[true, 2, true, 1], true, true, true]);
        for (const d of shut) { d.querySelector('summary').click(); await until(() => d.open); }
      }
      // ---- r21 (A): a comment on a document or a capture opens in place: a row's click never takes
      // the pane away. Its place (and O) goes there: a document in the editor area at its passage,
      // Comments still shown; where the pane it needs shares Comments' slot (a capture, or Comments
      // maximized), over Comments with a "‹ Comments" back that restores the list, the row and the scroll.
      {
        CB.panes.maximize('right', false);
        pane().style.maxWidth = '';
        dispatchEvent(new Event('resize'));
        const isoA = t => new Date(t).toISOString(), tA = Date.now(), calls = [], had = { artifacts: CB.artifacts, plan: CB.plan };
        const fresh = { side: '', file: '', status: 'draft', round: 0, created: isoA(tA), updated: isoA(tA) };
        REVIEW.comments.push({ id: 'qd1', kind: 'doc', doc: { key: 'ACME-12', name: 'qa-17.md', role: 'qa', heading: 'R-05' }, start: 12, end: 13, anchor: '', body: 'The capture shows the old label.', ...fresh },
          { id: 'qm1', kind: 'media', media: { name: 'login-after.png' }, start: 0, end: 0, anchor: '', body: 'The button is cut at 375.', ...fresh });
        const showsOver = id => CB.panes.show('artifacts', 'test') || id;
        CB.artifacts = { report: n => { calls.push(['report', n]); showsOver(); }, open: n => { calls.push(['open', n]); showsOver(); }, openAt: (n, l) => { calls.push(['openAt', n, l.start, l.end]); return true; } };
        await CB.reviews.load(SPACE);
        CB.panes.show('comments', 'test');
        CB.commentsPane.tab('drafts');
        await until(() => !!row('qd1') && !!row('qm1') && CB.panes.active('right') === 'comments');
        row('qd1').querySelector('.tp-cr').click();
        await until(() => row('qd1').hasAttribute('data-open'));
        await sleep(200);
        check('Z6-05: a click on a document comment\'s row opens it in place and its passage in an editor tab, as O does: Comments stays shown in its slot',
          [CB.panes.active('right'), row('qd1').hasAttribute('data-open'), calls], ['comments', true, [['openAt', 'qa-17.md', 12, 13]]]);
        calls.length = 0;
        row('qd1').querySelector('.tp-cr > .pa-pl').click();
        await sleep(200);
        check('r21: its place goes to the report in the editor area at the comment\'s lines, Comments still shown, the row still open',
          [calls, CB.panes.active('right'), row('qd1').hasAttribute('data-open')], [[['openAt', 'qa-17.md', 12, 13]], 'comments', true]);
        calls.length = 0;
        row('qd1').querySelector('.tp-cr').focus();
        key('o');
        await sleep(100);
        check('r21: O goes there the same way', calls, [['openAt', 'qa-17.md', 12, 13]]);
        calls.length = 0;
        row('qm1').querySelector('.tp-cr').click();
        await until(() => row('qm1').hasAttribute('data-open'));
        await sleep(200);
        check('r21: a click on a capture\'s comment opens it in place too, no capture shown', [CB.panes.active('right'), calls], ['comments', []]);
        const list = q('.cm-pane .cm-body');
        list.scrollTop = Math.min(40, list.scrollHeight - list.clientHeight);
        const top = list.scrollTop;
        row('qm1').querySelector('.tp-cr > .pa-pl').click();
        await until(() => CB.panes.active('right') === 'artifacts' && !!q('.cm-back'));
        const back = q('.cm-back');
        check('r21: the capture\'s place opens it where Artifacts sits, over Comments here, under a back line naming the place it came for',
          [calls, CB.panes.active('right'), !!back && back.nextElementSibling === q('.rp-body[data-rp-pane="artifacts"]'), words(back && back.querySelector('.cm-back-btn')), words(back && back.querySelector('.cm-back-on')), !!back && back.getBoundingClientRect().height > 0],
          [[['open', 'login-after.png']], 'artifacts', true, 'Comments', 'login-after.png', true]);
        back.querySelector('.cm-back-btn').click();
        await until(() => CB.panes.active('right') === 'comments' && !!row('qm1'));
        await sleep(100);
        check('r21: ‹ Comments restores the list as left: the row open, its scroll, the back line gone',
          [CB.panes.active('right'), CB.commentsPane.opened(), Math.round(q('.cm-pane .cm-body').scrollTop) === Math.round(top), !!q('.cm-back')], ['comments', 'qm1', true, false]);
        // maximized, a document's place has no editor beside it: over Comments, with the same way back
        calls.length = 0;
        CB.panes.maximize('right', true);
        dispatchEvent(new Event('resize'));
        await until(() => CB.panes.maximized('right') && !!row('qd1'));
        row('qd1').querySelector('.tp-cr').click();
        await until(() => row('qd1').hasAttribute('data-open'));
        row('qd1').querySelector('.tp-cr > .pa-pl').click();
        await until(() => CB.panes.active('right') === 'artifacts' && !!q('.cm-back'));
        check('r21: maximized, a document\'s place opens the report over Comments with the way back', [calls, !!q('.cm-back')], [[['report', 'qa-17.md']], true]);
        q('.cm-back .cm-back-btn').click();
        await until(() => CB.panes.active('right') === 'comments' && !!row('qd1'));
        check('r21: back from it, the row is open where it was', [CB.commentsPane.opened(), !!q('.cm-back')], ['qd1', false]);
        // Esc is the same back, from the pane it opened, the list's scroll kept
        const listM = q('.cm-pane .cm-body');
        listM.scrollTop = Math.min(30, listM.scrollHeight - listM.clientHeight);
        const topM = listM.scrollTop;
        row('qd1').querySelector('.tp-cr > .pa-pl').click();
        await until(() => CB.panes.active('right') === 'artifacts' && !!q('.cm-back'));
        const esc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
        (q('.rp-body[data-rp-pane="artifacts"]') || document.body).dispatchEvent(esc);
        await until(() => CB.panes.active('right') === 'comments' && !!row('qd1'));
        await sleep(100);
        check('r21: Esc in the report goes back as ‹ Comments does: the row open, its scroll, the back line gone, still maximized (the next Esc restores)',
          [esc.defaultPrevented, CB.commentsPane.opened(), Math.round(q('.cm-pane .cm-body').scrollTop) === Math.round(topM), !!q('.cm-back'), CB.panes.maximized('right')], [true, 'qd1', true, false, true]);
        CB.panes.maximize('right', false);
        dispatchEvent(new Event('resize'));
        // Artifacts docked in another slot: the capture shows there, Comments untouched, no back line
        calls.length = 0;
        CB.dock.move('artifacts', 'left');
        CB.panes.show('comments', 'test');
        await until(() => CB.rp.slots.slotOf('artifacts') === 'left' && CB.panes.active('right') === 'comments' && !!row('qm1'));
        row('qm1').querySelector('.tp-cr > .pa-pl').click();
        await until(() => CB.panes.active('left') === 'artifacts');
        await sleep(100);
        check('r21: docked in another slot, the capture shows there; Comments stays shown, its open row as it was, no back line',
          [calls, CB.panes.active('left'), CB.panes.active('right'), CB.commentsPane.opened(), !!q('.cm-back')], [[['open', 'login-after.png']], 'artifacts', 'comments', 'qd1', false]);
        CB.dock.move('artifacts', 'right');
        CB.panes.show('comments', 'test');
        Object.assign(CB, had);
        for (const id of ['qd1', 'qm1']) REVIEW.comments.splice(REVIEW.comments.findIndex(c => c.id === id), 1);
        await CB.reviews.load(SPACE);
      }
      // ---- r21 (A2): a list's rows under heads by what they are on: Code (by repo), the Plan, each QA
      // report, Media, each with its count; a row under a head drops what the head says; one kind, no
      // heads; a head folds and stays folded for the workspace; J / K go over rows, never a head
      {
        CB.panes.maximize('right', false);
        dispatchEvent(new Event('resize'));
        const isoS = t => new Date(t).toISOString(), tS = Date.now(), fresh = { side: '', file: '', status: 'draft', round: 0, created: isoS(tS), updated: isoS(tS) };
        const added = [{ id: 'sp1', kind: 'doc', doc: { key: 'ACME-12', name: 'ACME-12-plan.md', role: 'plan', heading: 'Approach' }, start: 5, end: 6, anchor: '', body: 'Say why the cap is 5.', ...fresh },
          { id: 'sq1', kind: 'doc', doc: { key: 'ACME-12', name: 'ACME-12-qa-17.md', role: 'qa', heading: 'R-05' }, start: 12, end: 13, anchor: '', body: 'R-05 should fail.', ...fresh },
          { id: 'sm1', kind: 'media', media: { name: 'qa-17/login-after.png' }, start: 0, end: 0, anchor: '', body: 'Cut at 375.', ...fresh },
          { id: 'sp2', kind: 'doc', doc: { key: 'ACME-12', name: 'ACME-12-plan.md', role: 'plan', heading: 'Recommendation' }, start: 9, end: 9, anchor: '', body: 'Why a link?', ...fresh },
          { id: 'sq2', kind: 'doc', doc: { key: 'ACME-12', name: 'ACME-12-qa-17.md', role: 'qa', heading: 'Build and deploy' }, start: 3, end: 3, anchor: '', body: 'Name the host.', ...fresh }];
        REVIEW.comments.push(...added);
        await CB.reviews.load(SPACE);
        CB.panes.show('comments', 'test');
        CB.commentsPane.tab('drafts');
        await until(() => !!row('sp1') && !!row('sm1') && !!q('.cm-pane .cm-sec'));
        const heads = () => qa('.cm-pane .cm-body .cm-sec').filter(d => d.offsetParent).map(d => [words(d.querySelector(':scope > .cm-sec-h .nm')), +words(d.querySelector(':scope > .cm-sec-h .pa-q')), d.open]);
        const code = q('.cm-pane .cm-sec[data-kind="code"]'), codeRows = code ? qa('.cm-pane .cm-sec[data-kind="code"] .pa-cr').length : 0;
        check('A2: mixed, the rows sit under Code, Plan, QA 17 report and Media in that order, each with its count and a button naming where it goes, 24 high (Z6-08); Code by repo',
          [heads().map(h => h[0]), heads().map(h => h[1])[0] === codeRows, heads().slice(1).map(h => h[1]), qa('.cm-pane .cm-sec[data-kind="code"] .cm-repo').map(r => words(r).replace(/\d+$/, '')), qa('.cm-pane .cm-sec > .cm-sec-h .cm-sec-open').map(words), !!q('.cm-pane .cm-sec-h svg'), qa('.cm-pane .cm-sec > .cm-sec-h .cm-sec-open').filter(b => b.offsetParent).every(b => Math.round(b.getBoundingClientRect().height) >= 24)],
          [['Code', 'Plan', 'QA 17 report', 'Media'], true, [2, 2, 1], ['api', 'web'], ['Changes', 'Plan', 'Report', 'Captures'], true, true]);
        check('A2: under its head a row says the passage only; code keeps file:line', ['sp1', 'sq1', 'sm1', 'b'].map(id => row(id) && row(id).querySelector('.pa-pl').getAttribute('title')),
          ['Approach', 'R-05', 'login-after.png', row('b') && row('b').querySelector('.pa-pl').getAttribute('title')]);
        check('A2: a document row\'s place no longer names the document', ['sp1', 'sq1'].map(id => /plan|qa-17/i.test(words(row(id).querySelector('.pa-pl')))), [false, false]);
        // r22: a heading cut keeps its start and its last word, the ellipsis between, only where both
        // halves keep 4 characters; else it is cut at its end ("Recommend…"), never "Recomm…dation"
        {
          const body = q('.cm-pane .cm-body'), cell = id => row(id).querySelector('.pa-pl'), f = id => cell(id).querySelector('.f');
          const ch = (() => { const s = document.createElement('span'); s.style.cssText = 'display:inline-block;width:10ch'; cell('sq2').append(s); const w = s.getBoundingClientRect().width / 10; s.remove(); return w; })();
          const shape = id => { const e = f(id), h = e.querySelector('.fh') || e, t = e.querySelector('.ft'), after = getComputedStyle(h, '::after').content;
            const shows = !t || t.offsetTop > h.offsetTop ? 'start' : 'both';
            return [shows, h.scrollWidth > h.clientWidth + 1 || after.includes('…') ? 'cut' : 'whole', Math.floor(h.clientWidth / ch + 0.05) >= 5 || h.scrollWidth <= h.clientWidth + 1]; };
          const at = async n => { body.style.setProperty('--pa-pl-max', n + 'ch'); await CB.pane.tagsSettled(); return ['sq2', 'sp2'].map(shape); };
          check('r22: a heading is cut between words, the last word kept, where both halves keep 4 characters; narrower, at its end; a one-word heading at its end',
            [await at(12), await at(13), await at(40)],
            [[['start', 'cut', true], ['start', 'cut', true]], [['both', 'cut', true], ['start', 'cut', true]], [['both', 'whole', true], ['start', 'whole', true]]]);
          body.style.removeProperty('--pa-pl-max');
          await CB.pane.tagsSettled();
        }
        // r23 (a3-64): two files that begin alike never read alike in a short place column
        {
          const two = [{ ...fresh, id: 'ss1', file: 'api/service_m365_group_site_test.go', start: 1, end: 1, side: 'new', anchor: '', body: 'One.' },
            { ...fresh, id: 'ss2', file: 'api/service_m365_test.go', start: 1, end: 1, side: 'new', anchor: '', body: 'Two.' }];
          REVIEW.comments.push(...two);
          await CB.reviews.load(SPACE);
          await until(() => !!row('ss1') && !!row('ss2'));
          const body = q('.cm-pane .cm-body');
          body.style.setProperty('--pa-pl-max', '115px');
          await CB.pane.tagsSettled();
          const ch = (() => { const n = row('ss1').querySelector('.pa-pl .n'); return n.getBoundingClientRect().width / n.textContent.length; })();
          const fits = el => Math.floor(el.clientWidth / ch + 0.05), cut = el => el.scrollWidth > el.clientWidth + 1;
          const seen = id => { const pl = row(id).querySelector('.pa-pl'), h = pl.querySelector('.fh'), t = pl.querySelector('.ft'), n = pl.querySelector('.n'), f = pl.querySelector('.f');
            if (!h) return words(f) + words(n);
            const head = cut(h) ? h.textContent.slice(0, Math.max(0, fits(h) - 1)) + '…' : h.textContent, tt = t.textContent, tail = cut(t) ? tt.slice(tt.length - fits(t)) : tt;
            return head + tail + words(n); };
          const a = seen('ss1'), b = seen('ss2');
          check('r23 a3-64: in a 115px place column two files that begin alike read differently, each keeping the part that tells it apart and its extension',
            [Math.round(row('ss1').querySelector('.pa-pl').getBoundingClientRect().width) <= 116, a !== b, /site_test\.go:1$/.test(a), /test\.go:1$/.test(b)], [true, true, true, true]);
          body.style.removeProperty('--pa-pl-max');
          for (const x of two) REVIEW.comments.splice(REVIEW.comments.findIndex(c => c.id === x.id), 1);
          await CB.reviews.load(SPACE);
          await until(() => !row('ss1'));
        }
        // J / K go over the rows and never stop on a head
        const firstRow = qa('.cm-pane .cm-body .pa-cr > .tp-cr').filter(el => el.offsetParent)[0];
        firstRow.focus();
        const landed = new Set();
        for (let i = 0; i < 14; i++) { key('j'); landed.add(document.activeElement); }
        check('A2: J goes over the rows of every section and never lands on a head', [[...landed].some(el => el.matches && el.matches('.cm-sec-h')), landed.has(row('sm1').querySelector('.tp-cr'))], [false, true]);
        // a head folds; folded it stays so as the list draws again and after another tab
        const plan = () => q('.cm-pane .cm-sec[data-kind="plan"]');
        plan().querySelector(':scope > .cm-sec-h .nm').click();
        await until(() => !plan().open);
        await CB.reviews.load(SPACE);
        CB.commentsPane.tab('open');
        await until(() => !row('sp1') || !row('sp1').offsetParent);
        CB.commentsPane.tab('drafts');
        await until(() => !!plan());
        check('A2: a folded head stays folded for the workspace as the list draws again and after another tab; its rows are no J / K stop', [plan().open, row('sp1').offsetParent === null], [false, true]);
        plan().querySelector(':scope > .cm-sec-h .nm').click();
        await until(() => plan().open);
        // Code's Open is the Changes pane
        q('.cm-pane .cm-sec[data-kind="code"] > .cm-sec-h .cm-sec-open').click();
        await sleep(200);
        check('A2: Code\'s Open shows the Changes pane, its head not folded by it', [['left', 'right', 'bottom'].some(sl => CB.panes.active(sl) === 'changes') || (CB.views && CB.views.current() === 'changes'), q('.cm-pane .cm-sec[data-kind="code"]').open], [true, true]);
        // one kind: no heads
        for (const a of added) REVIEW.comments.splice(REVIEW.comments.findIndex(c => c.id === a.id), 1);
        await CB.reviews.load(SPACE);
        await until(() => !row('sp1'));
        check('A2: a list on one kind has no heads, its rows as before', [qa('.cm-pane .cm-body .cm-sec').length, row('b') && words(row('b').querySelector('.pa-pl')).includes(':')], [0, true]);
      }
      check('the page threw no error', ERRORS, []);
    } catch (err) { OUT.error = String((err && err.stack) || err); } finally {
      OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
      document.getElementById('out').textContent = JSON.stringify(OUT, null, 1);
    }
  });
})();
