'use strict';
// qacases.js: the browser test of the QA pane on the shared pane anatomy (artifacts.js, pane.js) and
// the hand-off page of the Ticket pane (handoff.js), run in qa.html on overviewstub.js's workspaces
// and planqastub.js's listing of ACME-12 (run 4 live on its sandbox, run 3 done on the dev env) and
// ACME-14's hand-off: the one head and its live tally, Criteria | Captures | Report, a criterion
// opening in place, the lines of captures and their filter chips, J / K, the capture opened in the
// pane and Esc, the pane at 380 and 520, maximized and docked bottom with nothing off the edge, the
// empty state, a criterion's captures in the report, and the hand-off's chips, merge order and Decide
// R-04. It writes {cases: [{label, ok, got, want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  // views draw once a frame (CB.draws, perf r33); a look right after an action comes after its frame
  const settleDraws = () => { if (window.CB && CB.draws) CB.draws.flush(); };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(50); } return true; }
  const $1 = s => document.querySelector(s);
  const $all = s => [...document.querySelectorAll(s)];
  const text = s => ($1(s) ? $1(s).textContent.trim() : null);

  addEventListener('DOMContentLoaded', async () => {
    try {
      const { P } = OV;
      await until(() => READY && CB.ws.dashData() && S.pid === 'acme-12');

      const pane = $1('#rpArtifacts'), lightbox = () => CB.artifacts.lightbox();
      const key = (el, k, more = {}) => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...more }));
      const rows = () => $all('#rpArtifacts .af-body .af-tile').filter(el => el.offsetParent);
      // toolRow reads the viewer's tool row: the tools cut at its edge (never any), those folded into
      // its ⋯, and what the ⋯ lists first
      const toolRow = async () => {
        const bar = $1('#rpArtifacts .af-lb-top .pa-bar'), br = bar.getBoundingClientRect(), els = $all('#rpArtifacts .af-lb-top .pa-bar > button');
        const id = b => b.dataset.v || b.dataset.tool || b.dataset.lb;
        const clipped = els.filter(b => b.offsetParent && (b.getBoundingClientRect().right > br.right + 0.5 || b.getBoundingClientRect().left < br.left - 0.5)).map(id);
        const folded = els.filter(b => b.hasAttribute('data-of')).map(id), shown = els.filter(b => b.offsetParent).map(id);
        $1('#rpArtifacts .af-lb-top [data-lb="more"]').click();
        await sleep(30);
        const listed = $all('#menu .mi').slice(0, folded.length).map(m => m.textContent.trim());
        if (typeof hideMenu === 'function') hideMenu(); else $1('#menu').classList.add('hidden');
        return { clipped, folded, listed, shown };
      };
      // spill names what runs past the pane's edges, or past its slot: nothing may
      const spill = () => {
        const pr = pane.getBoundingClientRect();
        return $all('#rpArtifacts *').filter(el => el.offsetParent && !el.closest('.af-canvas, .af-layer, .af-report')).filter(el => { const r = el.getBoundingClientRect(); return r.width > 0 && (r.right > pr.right + 1 || r.left < pr.left - 1 || (r.height > 0 && r.top > pr.bottom + 1 && !el.closest('.tp-body, .af-lb-rail'))); })
          .map(el => el.className || el.tagName).slice(0, 5);
      };
      // r16: the rail's tiles grew (a 76px rail, 62 before), so at 1280 the left slot gives 40px, by a
      // drag of its edge as the user would, for the right slot to reach the medium tier's widths asked
      const leftTo = px => { const h = $1('#splitSide'), x = h.getBoundingClientRect().left; h.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, clientX: x })); dispatchEvent(new MouseEvent('mousemove', { clientX: x - ($1('#sidebar').offsetWidth - px) })); dispatchEvent(new MouseEvent('mouseup')); };
      const width = async w => { leftTo(200); setRightWidth(w); dispatchEvent(new Event('resize')); await sleep(400); };

      CB.panes.show('artifacts');
      await until(() => !!$1('#rpArtifacts .qa .tp-head .tp-status'));
      // ODD is a finished run's report in a shape of its own: another title, its verdict bold in a list
      const ODD = '# QA pass 4 for the consent change\nStarted: 2026-10-20 22:34 UTC\nFinished: 2026-10-20 22:41 UTC\n\n- **Verdict:** PASS\n\n## Criteria\n| ID | Criterion | Verdict | Evidence |\n|---|---|---|---|\n'
        + '| R-01 | Requirements note + Approve as admin, with the scopes the account asks for listed under it | PASS | Seen on the consent screen of run 4, signed in as the account admin |\n| R-02 | Button goes to the org consent | verified by hand | The redirect carries the org id |\n';
      // MANY is a report of 31 criteria as long as a real ticket writes them, with no captures
      const MANY = '# ACME-12 QA 4\nRun: 4\nVerdict: PASS\n\n## Criteria\n| ID | Criterion | Verdict | Evidence | Artifacts |\n|---|---|---|---|---|\n'
        + Array.from({ length: 31 }, (_, i) => `| R-${String(i + 1).padStart(2, '0')} | The export keeps every column of the list in the order the list shows them, with the filters that were applied named in its first line, case ${i + 1} | PASS | Seen in run 4 | |`).join('\n') + '\n';
      const colW = () => $1('#rpArtifacts .qa-col').getBoundingClientRect().width;
      const relist = async change => { change(PQ_LISTING); CB.artifacts.refresh(); await sleep(600); };
      const W = window.wide;
      if (WIDE) {
        // 2560 maximized: content takes the width, no text cut beside free space
        CB.panes.maximize('right', true);
        dispatchEvent(new Event('resize'));
        await until(() => !!$1('#rpArtifacts .qa.qa-split'), 5000);
        await sleep(400);
        for (const v of ['criteria', 'gallery', 'report']) { $1(`#rpArtifacts .tp-tab[data-af-view="${v}"]`).click(); await sleep(500); check(W.label(`QA, ${v}`), W.cut(pane), []); }
        $1('#rpArtifacts .tp-tab[data-af-view="criteria"]').click();
        await sleep(300);
        $1('#rpArtifacts .af-critrow .tp-cr').click();
        await sleep(500);
        check(W.label('QA, a criterion opened'), W.cut(pane), []);
        const listW = $1('#rpArtifacts .qa-col').getBoundingClientRect().width;
        check('N-P10: maximized at 2560 the list is wider than the side pane ever is', listW > 560, true);
        const img = $1('#rpArtifacts .af-lb .af-canvas img, #rpArtifacts .af-lb .af-layer img');
        check('N-P10: a capture is not drawn past its own size to fill the column', !img || !img.naturalWidth || img.getBoundingClientRect().width <= img.naturalWidth + 1, true);
        await relist(l => { l.artifacts = []; l.reports[0].markdown = ODD; });
        await until(() => !!$1('#rpArtifacts .qa.qa-evs .qa-ev'), 5000);
        check(W.label('QA, no captures: the evidence beside the list'), W.cut(pane), []);
        await relist(l => { l.reports[0].markdown = MANY; });
        await until(() => $all('#rpArtifacts .af-critrow').length === 31, 5000);
        check(W.label('QA, no captures, 31 long criteria'), W.cut(pane), []);
        check('N-Q2: at 2560 the list is as wide as its longest row needs and no row is cut', [$all('#rpArtifacts .af-critrow .tp-tx').filter(t => t.scrollWidth > t.clientWidth + 1).length, colW() > 700, colW() <= pane.getBoundingClientRect().width * 0.6 + 1], [0, true, true]);
        // word ids (N-S9): the id column is as wide as the longest id, so none is cut
        await relist(l => { l.reports[0].markdown = MANY.replace('| R-01 |', '| Context |').replace('| R-02 |', '| Keep-green |'); });
        await until(() => $all('#rpArtifacts .af-critrow .tp-id').some(c => c.textContent.trim() === 'Keep-green'), 5000);
        check('N-S9: ids that are words are whole, the id column as wide as the longest of them', [$all('#rpArtifacts .af-critrow .tp-id').filter(c => c.scrollWidth > c.clientWidth + 1).map(c => c.textContent), new Set($all('#rpArtifacts .af-critrow .tp-id').map(c => Math.round(c.getBoundingClientRect().width))).size], [[], 1]);
        return;
      }
      await width(380);
      check('one head: the run, "independent" (not its env), one state word', [text('#rpArtifacts .tp-key'), text('#rpArtifacts .tp-chip'), text('#rpArtifacts .tp-status'), $1('#rpArtifacts .tp-status').dataset.tone, $all('#rpArtifacts .tp-head').length, /sv-acme1/.test(text('#rpArtifacts .tp-head'))],
        ['QA 4', 'independent', 'Running · 2 of 4', 'prog', 1, false]);
      if (!window.WIDE) await HEADFRAMES.run(check, document.querySelector('#rpArtifacts'), 'QA');
      check('the live tally is an outcome bar with its label line', [$all('#rpArtifacts .pa-tally .pa-stack i').map(i => [i.className, i.style.flex.split(' ')[0]]), $all('#rpArtifacts .pa-tally .pa-lbl span').map(x => x.textContent.trim())],
        [[['ok', '2'], ['run', '1'], ['wait', '1']], ['2 pass', '1 checking', '1 waits for env']]);
      { // W118a: QA criteria rows' words cut where a word ends: the pane is watched (wordclip.js)
        const pn = document.querySelector('#rpArtifacts'), r = pn && [...pn.querySelectorAll('.tp-tx.wclip')].find(e => e.getClientRects().length && e.getBoundingClientRect().width > 0);
        check('W118a: a QA criteria row too long for it is cut where a word ends ("Name the support…", not "Name the support requ…")',
          r ? await WORDCUT.fill(pn, r, 'Name the support request that asks for the export and the reply it gets when the month has no invoices at all') : 'no row shown', { wclip: true, mid: [], cut: true });
      }
      check('three tabs, opening on Criteria', [$all('#rpArtifacts .tp-tab').map(b => b.textContent), $1('#rpArtifacts .tp-tab[aria-selected="true"]').dataset.afView], [['Criteria4', 'Captures5', 'Report'], 'criteria']);
      check('a row per criterion, one glyph and one word each', $all('#rpArtifacts .af-critrow').map(r => [r.dataset.id, r.dataset.st, r.querySelector('.tp-ev').textContent]),
        [['R-01', 'ok', '1'], ['R-02', 'ok', '1'], ['R-03', 'run', 'checking'], ['R-04', 'wait', 'waits for env']]);
      check('the steps that need a real sign-in name their criteria', $all('#rpArtifacts .pa-note').map(n => n.textContent).some(x => /^R-04 needs a real sign-in/.test(x)), true);
      check('no refresh control, no round strip, no path in the pane', [!!$1('#rpArtifacts [data-af="refresh"]'), !!$1('#rpArtifacts .dc-rv'), /\/home\/me/.test(pane.textContent)], [false, false, false]);
      check('at 380 nothing runs off the edge', spill(), []);
      const first = $1('#rpArtifacts .af-critrow .tp-cr');
      check('evidence starts within 130px of the pane\'s top', first.getBoundingClientRect().top - pane.getBoundingClientRect().top <= 130, true);

      first.click();
      await until(() => !!$1('#rpArtifacts .af-critrow[data-open] .tp-crx'));
      check('a click opens the criterion in place: its evidence and the capture that proves it', [$1('#rpArtifacts .af-critrow[data-open]').dataset.id, $all('#rpArtifacts .tp-crx .qa-shot').map(b => b.dataset.afOpen), !!lightbox()],
        ['R-01', ['acme-12_after_requirements.png'], false]);
      key($1('#rpArtifacts .af-critrow[data-open] .tp-cr'), 'Escape');
      await until(() => !$1('#rpArtifacts .af-critrow[data-open]'));
      check('Esc closes it', [!!$1('#rpArtifacts .af-critrow[data-open]'), document.activeElement.closest('.af-critrow').dataset.id], [false, 'R-01']);

      key(document.activeElement, ']');
      await until(() => !!$1('#rpArtifacts .pa-bar [data-af-fc]') && rows().length > 0);
      check('] goes to Captures: one line of filter chips', [$all('#rpArtifacts .pa-bar .pa-fc:not(.pa-fcm)').map(b => b.textContent), $1('#rpArtifacts .pa-bar').getBoundingClientRect().height], [['All5', 'Pairs1', 'Video1', 'Commented0'], 32]);
      check('a line per capture, a state taken before and after on one', rows().map(r => [r.dataset.name, r.dataset.mate || '', r.querySelectorAll('.pa-th').length]),
        [['acme-12_after_requirements.png', 'acme-12_before_requirements.png', 2], ['acme-12_after_flow.webm', '', 1], ['acme-12_after_approved.png', '', 1], ['acme-12_after_old_flow.png', '', 1]]);
      check('the thumbs keep the capture\'s shape in a 48px line', rows().map(r => Math.round(r.getBoundingClientRect().height)), [48, 48, 48, 48]);
      check('the captures at 380: nothing off the edge, the first one within 175px', [spill(), rows()[0].getBoundingClientRect().top - pane.getBoundingClientRect().top <= 175], [[], true]);

      $1('#rpArtifacts [data-af-fc="pairs"]').click();
      await until(() => rows().length === 1);
      check('Pairs: only the states with both', [rows().map(r => r.dataset.pair), $1('#rpArtifacts [data-af-fc="pairs"]').getAttribute('aria-pressed')], [['1'], 'true']);
      $1('#rpArtifacts [data-af-fc="video"]').click();
      await until(() => rows().length === 1 && rows()[0].dataset.kind === 'video');
      check('Video: only the recordings', rows().map(r => r.dataset.name), ['acme-12_after_flow.webm']);
      $1('#rpArtifacts [data-af-fc="all"]').click();
      await until(() => rows().length === 4);

      $1('#rpArtifacts .af-body').focus();
      const sel = () => ($1('#rpArtifacts .af-tile.sel') || { dataset: {} }).dataset.name || '';
      const moved = [];
      for (const k of ['j', 'j', 'k', 'End', 'Home', 'j']) { key(document.activeElement, k); moved.push(sel()); }
      check('J and K move over the captures', moved, ['acme-12_after_requirements.png', 'acme-12_after_flow.webm', 'acme-12_after_requirements.png', 'acme-12_after_old_flow.png', 'acme-12_after_requirements.png', 'acme-12_after_flow.webm']);
      check('the picked line has the keyboard', document.activeElement.dataset.name, 'acme-12_after_flow.webm');

      key(document.activeElement, 'Enter');
      await until(() => !!lightbox() && !!$1('#rpArtifacts .af-lb .pa-crumb'));
      const lbRect = $1('.af-lb').getBoundingClientRect(), paneRect = pane.getBoundingClientRect();
      check('Enter opens the capture in the pane, not over the window', [lightbox().name, !!$1('#rpArtifacts .af-lb'), !!$1('.af-scrim'), !!$1('.modal'), lbRect.left >= paneRect.left - 1 && lbRect.right <= paneRect.right + 1, !!$1('.af-lb').closest('#rpanel')],
        ['acme-12_after_flow.webm', true, false, false, true, true]);
      check('its back line: the list, the capture, its place', [text('#rpArtifacts .pa-crumb .bk'), text('#rpArtifacts .pa-crumb .nm'), text('#rpArtifacts .pa-crumb .pa-q'), rows().length], ['Captures', 'flow', '3 of 5', 0]);
      check('the viewer at 380: nothing off the edge', spill(), []);
      key($1('#rpArtifacts .af-lb'), 'ArrowLeft');
      await until(() => lightbox().name !== 'acme-12_after_flow.webm');
      check('a state taken before and after: its views in one line, all that fit', [lightbox().name, $all('#rpArtifacts .af-lb [data-lb="view"]').filter(b => b.offsetParent).map(b => [b.textContent, b.getAttribute('aria-pressed')]), Math.round($1('#rpArtifacts .af-lb-top .pa-bar').getBoundingClientRect().height)],
        ['acme-12_after_requirements.png', [['Before', 'false'], ['After', 'true'], ['Side by side', 'false'], ['Swipe', 'false']], 32]);
      const at380 = await toolRow();
      check('the tool row at 380: no tool is cut, the ⋯ always there', [at380.clipped, at380.shown.includes('more'), at380.listed.length === at380.folded.length], [[], true, true]);
      $1('#rpArtifacts .af-lb').style.maxWidth = '250px';
      dispatchEvent(new Event('resize'));
      await sleep(120);
      const narrow = await toolRow();
      check('a row truly too narrow (250): Side by side leaves first for the ⋯, which names what left; still nothing cut', [narrow.clipped, narrow.folded[0], narrow.shown.includes('more'), narrow.listed.includes('Side by side'), narrow.listed.length === narrow.folded.length, narrow.shown.includes('before') && narrow.shown.includes('after')],
        [[], 'sbs', true, true, true, true]);
      $1('#rpArtifacts .af-lb').style.maxWidth = '';
      dispatchEvent(new Event('resize'));
      await sleep(120);
      check('room again: every tool is back in the row', $all('#rpArtifacts .af-lb-top .pa-bar > [data-of]').length, 0);
      {
        // Z6-26: Side by side in a pane under 700 maximizes it; a side's name ends in an ellipsis; the ⋯ is in sentence case
        $1('#rpArtifacts .af-lb [data-v="sbs"]').click();
        await until(() => $all('#rpArtifacts .af-side-lbl').length === 2 && CB.panes.maximized('right'), 3000);
        const nm = $1('#rpArtifacts .af-side-lbl > span:last-child');
        check('Side by side in a pane under 700 wide maximizes it: the two sides get the room (Z6-26)', [CB.panes.maximized('right'), $all('#rpArtifacts .af-side-lbl').length], [true, 2]);
        check('a side\'s name ends in an ellipsis, whole in its tooltip (Z6-26)', [getComputedStyle(nm).textOverflow, nm.title], ['ellipsis', 'acme-12_before_requirements.png']);
        $1('#rpArtifacts .af-lb-top [data-lb="more"]').click();
        await sleep(30);
        const labels = $all('#menu .mi').map(m => m.textContent.trim()).filter(Boolean);
        if (typeof hideMenu === 'function') hideMenu();
        check('the viewer\'s ⋯ is in sentence case: no word after the first capitalized but a name (Z6-26)', labels.filter(l => /\s[A-Z][a-z]/.test(l.replace(/^(Before|After|Side by side|Swipe|Pan|Box|Point|Fit)$/, ''))), []);
        $1('#rpArtifacts .af-lb [data-v="after"]').click();
        await until(() => !$1('#rpArtifacts .af-side-lbl'), 3000);
        CB.panes.maximize('right', false);
        dispatchEvent(new Event('resize'));
        await sleep(300);
        $1('#rpArtifacts .af-lb').focus();
      }
      $1('#rpArtifacts .af-lb [data-v="before"]').click();
      await until(() => lightbox().name === 'acme-12_before_requirements.png');
      check('Before shows the before', [lightbox().name, $1('#rpArtifacts .af-lb [data-v="before"]').getAttribute('aria-pressed')], ['acme-12_before_requirements.png', 'true']);
      key($1('#rpArtifacts .af-lb'), 'Escape');
      await until(() => !lightbox(), 3000);
      check('Esc goes back to the list, on that capture', [!!lightbox(), !!$1('.af-lb'), rows().length, (document.activeElement.dataset || {}).mate], [false, false, 4, 'acme-12_before_requirements.png']);
      rows()[2].click();
      await until(() => !!lightbox());
      check('a click on a line opens it the same way', [lightbox().name, !!$1('#rpArtifacts .af-lb')], ['acme-12_after_approved.png', true]);
      $1('#rpArtifacts .af-lb [data-lbn="back"]').click();
      await until(() => !lightbox(), 3000);

      await width(380);
      pane.style.maxWidth = '380px'; // the harness's right slot stops at 422, over the narrow tier's 420
      rows()[2].click();
      await until(() => !!lightbox());
      check('tier narrow: the capture is pushed over the pane under its back line, no split', [pane.dataset.tier, Math.round(pane.getBoundingClientRect().width), !!$1('#rpArtifacts .af-lb.pa-view'), !!$1('#rpArtifacts .qa.qa-split')], ['narrow', 380, true, false]);
      $1('#rpArtifacts .af-lb [data-lbn="back"]').click();
      await until(() => !lightbox(), 3000);
      pane.style.maxWidth = '';

      await width(520);
      check('at 520 nothing runs off the edge', spill(), []);
      rows()[2].click();
      await until(() => !!lightbox());
      check('tier medium: still pushed, no split', [pane.dataset.tier, !!$1('#rpArtifacts .af-lb.pa-view'), !!$1('#rpArtifacts .qa.qa-split')], ['medium', true, false]);
      $1('#rpArtifacts .af-lb [data-lbn="back"]').click();
      await until(() => !lightbox(), 3000);

      // maximized: the list, the capture, its comments
      CB.panes.maximize('right', true);
      dispatchEvent(new Event('resize'));
      await until(() => !!lightbox() && !!$1('#rpArtifacts .qa.qa-split'));
      const col = () => $1('#rpArtifacts .qa-col').getBoundingClientRect(), view = () => $1('#rpArtifacts .af-lb').getBoundingClientRect();
      check('maximized, a capture shows beside the list', [CB.artifacts.evidence().name, rows().length, view().left >= col().right - 1, Math.round(col().width)], ['acme-12_after_approved.png', 4, true, 451]); // r16: the rail is 14px wider
      check('tier wide: the capture is a column beside the list, not pushed', [pane.dataset.tier, !!$1('#rpArtifacts .qa.qa-split'), !!$1('#rpArtifacts .af-lb.pa-view')], ['wide', true, false]);
      check('the collapsed line: the run, its criteria passing, the verdict', /^QA \d+ · \d+\/\d+ (pass|fail|open|running)$/.test(CB.pane.summaryOf('artifacts')), true);
      rows()[1].click();
      await until(() => lightbox().name === 'acme-12_after_flow.webm');
      check('a click on a line shows it beside, the list stays', [lightbox().name, rows().length, ($1('#rpArtifacts .af-tile.sel') || { dataset: {} }).dataset.name], ['acme-12_after_flow.webm', 4, 'acme-12_after_flow.webm']);
      $1('#rpArtifacts [data-af-view="criteria"]').click();
      await until(() => !!$1('#rpArtifacts .af-critrow'));
      $1('#rpArtifacts .af-critrow[data-id="R-01"] .tp-cr').click();
      await until(() => lightbox() && lightbox().name === 'acme-12_after_requirements.png');
      check('a criterion shows its capture beside', [CB.artifacts.evidence(), !!$1('#rpArtifacts .af-critrow[data-id="R-01"][data-open]')], [{ name: 'acme-12_after_requirements.png', cited: 'R-01' }, true]);
      const headR = $1('#rpArtifacts .qa-top').getBoundingClientRect(), paneR = pane.getBoundingClientRect(), lbR = view();
      check('maximized: one head across the whole pane, the columns under it', [$all('#rpArtifacts .tp-head').length, Math.round(headR.width) === Math.round(paneR.width), lbR.top >= headR.bottom - 1, col().top >= headR.bottom - 1, text('#rpArtifacts .tp-chip')],
        [1, true, true, true, 'independent']);
      const wide = await toolRow();
      check('maximized: every tool of a pair shows in the row, none folded, none cut', [wide.clipped, wide.folded, wide.shown], [[], [], ['before', 'after', 'sbs', 'swipe', 'pan', 'box', 'point', 'fit', 'more']]);
      check('maximized, nothing runs off the edge', spill(), []);
      // a click that shows a file goes there: the editor comes out from under the maximized pane
      CB.artifacts.view('report');
      await until(() => !!$1('#rpArtifacts .af-report'));
      const opened = [], openWas = window.openFile;
      window.openFile = p => { opened.push(String(p).split('/').pop()); };
      $1('#rpArtifacts .af-report, #rpArtifacts .af-body').dispatchEvent(new KeyboardEvent('keydown', { key: 'o', bubbles: true }));
      await sleep(80);
      check('maximized, Open in editor restores the pane and opens the report\'s file (CB.pane.reveal)', [CB.panes.maximized('right'), opened.length, /\.md$/.test(opened[0] || '')], [false, 1, true]);
      window.openFile = openWas;
      CB.artifacts.view('criteria');
      // a call that never reached the server: one sentence and Try again, the listing kept
      const fetchWas = window.fetch;
      window.fetch = async (url, opts) => { if (String(url).includes('/api/artifacts?')) throw new TypeError('Failed to fetch'); return fetchWas(url, opts); };
      CB.artifacts.refresh();
      await until(() => !!$1('#rpArtifacts .pa-down'), 3000);
      check('the server unreachable: one sentence and Try again, never the cause; the listing stays', [text('#rpArtifacts .pa-down b'), /fetch|did not answer/i.test(text('#rpArtifacts .pa-down')), !!$1('#rpArtifacts .pa-down [data-pa="retry"]'), rows().length > 0 || !!$1('#rpArtifacts .af-critrow')], [connutil.WORDS.title, false, true, true]);
      window.fetch = fetchWas;
      $1('#rpArtifacts .pa-down [data-pa="retry"]').click();
      await until(() => !$1('#rpArtifacts .pa-down'), 3000);
      check('Try again reads the listing and the notice goes', !!$1('#rpArtifacts .pa-down'), false);
      dispatchEvent(new Event('resize'));
      await until(() => !lightbox());
      check('restored, the pane is the list alone again', [!!lightbox(), !!$1('#rpArtifacts .qa.qa-split'), !!$1('#rpArtifacts .af-critrow')], [false, false, true]);
      check('the QA step note comes from the run', handoffutil.stepNotes('qa', { qa: CB.artifacts.stageOf('ACME-12') }), { qa: 'QA run 4' });

      // docked bottom: the tabs stacked at the left, the captures, the capture picked
      CB.dock.move('artifacts', 'bottom');
      CB.panes.show('artifacts');
      CB.artifacts.view('gallery');
      await until(() => !!$1('#bpanel #rpArtifacts .qa') && rows().length === 4);
      check('docked bottom beside a right pane, the lines of captures show and nothing runs off', [rows().filter(r => r.getBoundingClientRect().top < $1('#bpanel').getBoundingClientRect().bottom).length >= 2, spill()], [true, []]);
      $1('#sidebar').style.display = 'none';
      CB.panes.hide('right');
      dispatchEvent(new Event('resize'));
      await until(() => !!lightbox() && !!$1('#bpanel #rpArtifacts .qa.qa-split') && rows().length === 4);
      check('tier short (docked bottom, wide): the split, not pushed', [pane.dataset.tier, !!$1('#rpArtifacts .qa.qa-split'), !!$1('#rpArtifacts .af-lb.pa-view')], ['short', true, false]);
      await until(() => { const lb = lightbox(); return !!lb && !!lb.stages && !!lb.stages[0] && !!lb.stages[0].el.getBoundingClientRect().height && rows().length === 4; });
      const slot = $1('#bpanel').getBoundingClientRect(), tabs = $1('#rpArtifacts .tp-tabs').getBoundingClientRect(), stage = $1('#rpArtifacts .af-stage').getBoundingClientRect();
      check('docked bottom shows captures: the lines and the capture picked, in the slot', [rows().filter(r => r.getBoundingClientRect().bottom <= slot.bottom + 1).length >= 3, stage.height >= 120 && stage.bottom <= slot.bottom + 1, stage.left >= col().right - 1],
        [true, true, true]);
      rows()[0].click();
      await until(() => lightbox() && lightbox().name === 'acme-12_after_requirements.png');
      await sleep(80);
      const low = await toolRow();
      check('docked bottom, wide: the tool row of a pair is not cut; what does not fit is in its ⋯', [low.clipped, low.listed.length === low.folded.length, low.shown.includes('more'), low.shown.length + low.folded.length], [[], true, true, 9]);
      const acts = $all('#rpArtifacts .af-card .cb-cm-act').filter(b => b.offsetParent), rail = $1('#rpArtifacts .af-lb-rail').getBoundingClientRect();
      check('docked bottom: a comment card\'s actions stay inside the rail', acts.filter(b => b.getBoundingClientRect().right > rail.right + 0.5).length, 0);
      check('its tabs stand at the left', [Math.round(tabs.width), getComputedStyle($1('#rpArtifacts .tp-tabs')).flexDirection, tabs.right <= col().left + 1], [132, 'column', true]);
      check('docked bottom, nothing runs off the edge', spill(), []);
      $1('#sidebar').style.display = '';
      CB.dock.reset();
      localStorage.removeItem('cb.dock.layout');
      CB.panes.show('artifacts');
      await until(() => !lightbox() && !!$1('#rpanel #rpArtifacts .qa'));
      await until(() => $1('#rpArtifacts').getBoundingClientRect().width > 0 && !$1('#bpanel #rpArtifacts'));

      CB.artifacts.open('acme-12_after_approved.png');
      await until(() => !!lightbox());
      check('a capture opened from elsewhere shows in the pane', [!!lightbox(), !!$1('#rpArtifacts .af-lb')], [true, true]);
      key($1('#rpArtifacts .af-lb'), 'Escape');
      await until(() => !lightbox(), 3000);

      CB.artifacts.report('ACME-12-qa-4.md');
      await until(() => !!$1('#rpArtifacts .af-report figure[data-name]'));
      check('a criterion in the report shows its captures', $all('#rpArtifacts .af-report figure[data-name]').map(f => f.dataset.name).includes('acme-12_after_approved.png'), true);
      {
        // w127e: a report with no comments keeps its comments chip, off, reading 0, saying why; a click picks nothing
        const chip = $1('#rpArtifacts .af-src [data-dc-chip]');
        check('w127e: no comments on the report: its comments chip keeps its place, off, reading 0, saying why', chip && [chip.textContent.trim(), chip.disabled, chip.title], ['0', true, 'No comments on these documents']);
        if (chip) {
          chip.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
          await sleep(100);
          check('w127e: a right click on it opens no menu', $all('#menu .mi').filter(m => m.getClientRects().length).length, 0);
        }
      }
      check('the Report leads with who ran it, when and where: the verdict and the tally are the head\'s alone (A2-37)', [$all('#rpArtifacts .qa-sum .pa-ck').length, $all('#rpArtifacts .qa-sum .pa-kv .k').map(k => k.textContent).filter(k => /Verdict|Criteria/.test(k)), $all('#rpArtifacts .tp-status').length], [0, [], 1]);
      check('the Report at 380: nothing off the edge', spill(), []);
      const folds = () => $all('#rpArtifacts .af-report .qa-rf[data-fold]');
      check('the Report is fold lines: a line per section, a title and a dim line each, 28px', [folds().length >= 2, folds().every(d => !!d.querySelector('summary b').textContent && Math.round(d.querySelector('summary').getBoundingClientRect().height) === 28), $all('#rpArtifacts .af-stat').length],
        [true, true, 0]);
      const shut = folds().find(d => !d.open);
      if (shut) { shut.querySelector('summary').click(); await until(() => shut.open); }
      check('a fold line opens its section in place', !shut || shut.open, true);
      check('the Report ends with its comments fold and the file\'s buttons', [text('#rpArtifacts .qa-rfoot summary b'), $all('#rpArtifacts .qa-rbtns .tp-btn').map(b => b.textContent)], ['Comments on the report', ['Open in editorO', 'Copy path']]);
      check('the Report with a fold open at 380: nothing off the edge', spill(), []);

      CB.ws.open(P.a14);
      await until(() => S.pid === 'acme-14');
      CB.panes.show('artifacts');
      await until(() => !!$1('#rpArtifacts .pa-empty'));
      check('nothing yet: the empty state teaches', [text('#rpArtifacts .pa-empty .eh'), $all('#rpArtifacts .pa-empty .tr').length, !!$1('#rpArtifacts .pa-empty kbd')], ['No QA yet', 3, true]);
      CB.panes.show('ticket');
      await until(() => !!$1('#rpTicket .tp-ho .tp-repos'));
      check('the hand-off is a section of the Ticket pane\'s Overview, under the ticket\'s head: nothing of it stands above', [/^Hand-off/.test(text('#rpTicket .tp-ho .tp-h')), !!$1('#rpTicket > .ho-page'), !!$1('#rpTicket .ho-title')], [true, false, false]);
      // the Next row waits until the ticket's criteria are read (N-U7)
      await until(() => !!$1('#rpTicket .ho-page:not(.hidden) .ho-ask') !== !!$1('#rpTicket .tp-who[data-who="you"]'), 3000);
      check('the open question is asked once: by the pane\'s Next row, else as an ask under the head', !!$1('#rpTicket .ho-page:not(.hidden) .ho-ask') !== !!$1('#rpTicket .tp-who[data-who="you"]'), true);
      check('the passes as chips; the question is not counted again there', $all('#rpTicket .tp-ho .tp-chip').map(c => c.textContent), ['9 passes', '5 fixed, re-tested in QA run 10', '3 declined as follow-ups']);
      check('one criteria list: the hand-off\'s acceptance rows are the Criteria\'s, no second table', [$all('#rpTicket .ho-acc, #rpTicket .qs-acc').length, ['R-01', 'R-02', 'R-04', 'R-06'].every(id => $all('#rpTicket .tp-segi').some(x => x.dataset.id === id))], [0, true]);
      check('the repos of the hand-off', $all('#rpTicket .tp-repos td:first-child').map(c => c.textContent).sort(), ['api', 'lib', 'web']);
      check('the review step note: ready for you', CB.inventory.get(P.a14).stage.steps.find(x => x.id === 'review').note, 'ready for you');
      settleDraws();
      check('Walk the change is the hand-off\'s one action, grey; Review hand-off is the header\'s', $all('#rpTicket .tp-ho .tp-btn').map(b => b.textContent), ['Walk the change']);
      await until(() => text('#wshead [data-wh="primary"]') === 'Decide R-04');
      check('the header\'s one primary is Decide R-04', [$all('#wshead [data-wh="primary"]').length, text('#wshead [data-wh="primary"]')], [1, 'Decide R-04']);
      $1('#wshead [data-wh="primary"]').click();
      await until(() => !!$1('#rpTicket .ho-composer textarea'));
      check('Decide opens the question to answer, the Ticket pane docked at its size, not maximized (a3-29)', [!!$1('#rpTicket .ho-composer textarea'), CB.panes.maximized('right')], [true, false]);
      CB.panes.maximize('right', false);
      await sleep(50);
      check('restored, the question being answered stays under the ticket\'s head', [!!$1('#rpTicket .tp > .tp-meta + .ho-page .ho-composer textarea'), $1('#rpTicket .tp').firstElementChild.classList.contains('tp-head')], [true, true]);
      {
        // D-29, D-36: the place's own row carries the words of the twin it replaced
        const titlesFor = async query => {
          CB.palette.open({ scope: '>', query });
          await until(() => CB.palette.state().rows.length);
          await sleep(100);
          const t = $all('.modal.pal [role="option"]').map(r => (r.querySelector('.pal-t') || r).textContent.trim());
          CB.palette.close();
          return t;
        };
        const draft = await titlesFor('draft'), evidence = await titlesFor('evidence'), handoff = await titlesFor('hand-off');
        check('">hand-off" lists one Hand-off, in the Ticket pane; ">draft", ">evidence" and ">hand-off" list no "Show the" or "Show Draft" row',
          [handoff.filter(t => /hand-off/i.test(t) && !/:/.test(t)), CB.palette.row('handoff.show', {}).subtitle, [...draft, ...evidence, ...handoff].filter(t => /^Show (the|Draft) /.test(t))],
          [['Hand-off'], 'In the Ticket pane', []]);
      }
      check('the palette has the stage commands; the Plan pane\'s is its own (no second Plan page)', ['plan.sendAnswers', 'handoff.decide', 'handoff.show', 'tool.plan', 'qa.evidence', 'plan.page'].map(id => CB.palette.commands().some(c => c.id === id)), [true, true, true, true, false, false]);
      // a3-31: a run older than the code says so once, with Run QA again; the Report's lead rows do
      // not repeat the verdict the head already gives
      {
        if (S.pid !== 'acme-12') { await CB.ws.open('/home/me/ws/ACME-12'); await until(() => S.pid === 'acme-12'); }
        PQ.listing.runs[0].live = null;
        const real = { state: CB.reviews.state, message: CB.wsHeader.message }, said = [];
        CB.reviews.state = ws => ({ workspace: ws, key: 'ACME-12', round: 3, comments: [], rounds: [{ n: 2, verdict: 'changes', delivered: 'typed', deliveredAt: new Date().toISOString(), comments: [] }] });
        CB.wsHeader.message = (path, words) => { said.push([path, words]); return true; };
        CB.panes.show('artifacts');
        CB.artifacts.view('report');
        await sleep(4200); // past the listing's freshness: the focus reads it again
        dispatchEvent(new Event('focus'));
        await until(() => !!$1('#rpArtifacts .qa-stale'), 8000);
        check('a run older than the code says so in one line, with Run QA again', [$all('#rpArtifacts .qa-stale').length, text('#rpArtifacts .qa-stale .t'), text('#rpArtifacts .qa-stale button')],
          [1, 'Older than the code · round 2 changed it after this run', 'Run QA again']);
        const stale = $1('#rpArtifacts .qa-stale'), pr = pane.getBoundingClientRect();
        check('the line fits the pane', !!stale && stale.getBoundingClientRect().right <= pr.right + 1 && stale.scrollWidth <= stale.clientWidth + 1, true);
        { // W119e: narrower, its words are cut where a word ends, the "…" after a word ("Older than the…", not "Older than the …")
          const t = stale && stale.querySelector('.t'), bad = [];
          if (t) {
            for (let w = 120; w <= 420; w += 4) {
              stale.style.width = `${w}px`;
              const t0 = performance.now();
              while (!wordclip.settled(pane) && performance.now() - t0 < 3000) await sleep(10);
              bad.push(...WORDCUT.mid(stale).map(s => `${w}px: ${s}`));
            }
            stale.style.width = '';
          }
          check('W119e: a pane\'s one-line notice, narrower, is cut where a word ends, its "…" after a word, never a space ("Older than the …")', [!!t && t.classList.contains('wclip'), bad], [true, []]);
        }
        check('the Report\'s lead rows leave the verdict to the head: said once', $all('#rpArtifacts .qa-sum .pa-kv, #rpArtifacts .qa-sum .tp-kv').map(k => k.textContent).filter(x => /^(Verdict|Criteria)/.test(x)), []);
        if ($1('#rpArtifacts .qa-stale button')) $1('#rpArtifacts .qa-stale button').click();
        check('Run QA again opens the agent\'s message box with the ask written', said, [['/home/me/ws/ACME-12', 'Run QA again on the current code of ACME-12: the last run is older than the changes since.']]);
        CB.reviews.state = real.state; CB.wsHeader.message = real.message;
      }
      // A2-43: the run picker counts each run's captures, and every run's together
      CB.panes.maximize('right', false);
      CB.ws.open(P.a12);
      await until(() => S.pid === 'acme-12');
      CB.panes.show('artifacts');
      await width(520);
      await until(() => !!$1('#rpArtifacts .tp-tab[data-af-view="gallery"]'), 3000);
      $1('#rpArtifacts .tp-tab[data-af-view="gallery"]').click();
      await until(() => !!$1('#rpArtifacts [data-pa="run"]'), 3000);
      $1('#rpArtifacts [data-pa="run"]').click();
      await sleep(200);
      const runItems = $all('#menu .mi').map(m => m.textContent.trim().replace(/^✓/, ''));
      const perRun = runItems.slice(1).map(x => +(/· (\d+) capture/.exec(x) || [])[1] || 0), every = +(/· (\d+) capture/.exec(runItems[0] || '') || [])[1];
      check('A2-43: the run picker says every run\'s captures, then each run\'s own', [/^Every run · \d+ captures?$/.test(runItems[0] || ''), perRun.length >= 2 && perRun.every(n => n > 0), every >= Math.max(...perRun, 0)], [true, true, true]);
      if (typeof hideMenu === 'function') hideMenu();
      {
        // MO-panes-9: another run picked fades its captures in; a capture arriving in the run comes in;
        // under reduced motion the run swaps at once. Slowed tokens hold the arrival long enough to see.
        const body = () => $1('#rpArtifacts .af-body'), root = document.documentElement.style;
        const slow = on => ['--motion-fast', '--motion-size'].forEach(k => (on ? root.setProperty(k, '4000ms') : root.removeProperty(k)));
        const pick = async i => { $1('#rpArtifacts [data-pa="run"]').click(); await sleep(200); $all('#menu .mi')[i].click(); };
        CB.motion.reduced(false);
        await pick(1);
        const faded = body().getAnimations().length >= 1;
        body().getAnimations().forEach(a => a.finish());
        CB.motion.reduced(true);
        await pick(0);
        const still = body().getAnimations().length;
        CB.motion.reduced(false);
        slow(true);
        const had = PQ_LISTING.artifacts.length, extra = 'acme-12_after_extra.png';
        PQ_LISTING.artifacts.push({ ...PQ_LISTING.artifacts[0], name: extra, path: PQ_LISTING.artifacts[0].path.replace(/[^/]+$/, extra), url: `/api/artifacts/file?key=ACME-12&name=${extra}`, modified: new Date().toISOString() });
        // its entry is read as it is put in (the move makes it in the same task): read later, a 4s entry
        // was over 40ms on, under load, its start set on a frame clock seconds behind the page's virtual
        // time (run.mjs), though nothing ended it (W118a)
        let came = false;
        const seen = new MutationObserver(rs => { for (const r of rs) for (const n of r.addedNodes) {
          const el = n.nodeType === 1 && (n.matches(`.af-tile[data-name="${extra}"]`) ? n : n.querySelector(`.af-tile[data-name="${extra}"]`));
          if (el) came = el.getAnimations().some(a => a.effect.getTiming().duration === 4000);
        } });
        seen.observe(body(), { childList: true, subtree: true });
        CB.artifacts.refresh();
        await until(() => !!$1(`#rpArtifacts .af-tile[data-name="${extra}"]`), 3000);
        await Promise.resolve();
        seen.disconnect();
        const tile = $1(`#rpArtifacts .af-tile[data-name="${extra}"]`);
        tile.getAnimations().forEach(a => a.finish());
        slow(false);
        CB.motion.reduced(null);
        PQ_LISTING.artifacts.length = had;
        CB.artifacts.refresh();
        await until(() => !$1(`#rpArtifacts .af-tile[data-name="${extra}"]`), 3000);
        check('MO-panes-9: another run fades its captures in, at once under reduced motion; a capture arriving comes in', [faded, still, came], [true, 0, true]);
      }
      $1('#rpArtifacts .tp-tab[data-af-view="criteria"]').click();
      await sleep(300);

      // A2-36: a finished run's report in a shape of its own still gives its verdict; never "Running"
      await relist(l => { l.reports[0].markdown = ODD; });
      await until(() => text('#rpArtifacts .tp-status') === 'Pass', 4000);
      check('A2-36: a report of another shape with "Verdict: PASS" reads Pass over its own rows, the live counter dropped; the tab counts the same rows',
        [text('#rpArtifacts .tp-status'), /Running/.test(text('#rpArtifacts .qa-top')), text('#rpArtifacts .tp-tab[data-af-view="criteria"]'), /1 of 2 pass/.test($1('#rpArtifacts .qa-top').textContent + ($1('#rpArtifacts .qa-top [title]') || {}).title)],
        ['Pass', false, 'Criteria2', true]);
      $1('#rpArtifacts .tp-tab[data-af-view="report"]').click();
      await sleep(400);
      check('N-P9: how long the run took reads as in every pane ("took 7m")', /· took 7m$/.test(($all('#rpArtifacts .qa-sum .pa-kv').find(r => r.querySelector('.k').textContent === 'Ran') || { textContent: '' }).querySelector ? $all('#rpArtifacts .qa-sum .pa-kv').find(r => r.querySelector('.k').textContent === 'Ran').querySelector('.v').textContent.trim() : ''), true);
      $1('#rpArtifacts .tp-tab[data-af-view="criteria"]').click();
      await sleep(300);

      // A2-L12: wide with no capture to show, the picked criterion's evidence is the second column
      await relist(l => { l.artifacts = []; });
      CB.panes.maximize('right', true);
      dispatchEvent(new Event('resize'));
      await until(() => !!$1('#rpArtifacts .qa.qa-evs .qa-ev'), 4000);
      const evR = () => $1('#rpArtifacts .qa-ev').getBoundingClientRect(), listR = () => $1('#rpArtifacts .qa-col').getBoundingClientRect();
      check('A2-L12: maximized without captures, the first criterion\'s evidence shows beside the list', [text('#rpArtifacts .qa-ev-h b'), /Seen on the consent screen/.test(text('#rpArtifacts .qa-ev')), evR().left >= listR().right - 1, ($1('#rpArtifacts .af-critrow.qa-pick') || { dataset: {} }).dataset.id], ['R-01', true, true, 'R-01']);
      $all('#rpArtifacts .af-critrow .tp-cr')[1].click();
      await sleep(300);
      check('A2-L12: a click picks the row, its evidence beside it, nothing opened in place', [text('#rpArtifacts .qa-ev-h b'), /redirect carries/.test(text('#rpArtifacts .qa-ev')), !!$1('#rpArtifacts .af-critrow .tp-crx'), $1('#rpArtifacts .af-critrow.qa-pick').dataset.id], ['R-02', true, false, 'R-02']);
      check('A2-L12: nothing runs off the edge', spill(), []);
      await relist(l => { l.reports[0].markdown = MANY; });
      await until(() => $all('#rpArtifacts .af-critrow').length === 31, 5000);
      { const pw = $1('#rpArtifacts .qa').getBoundingClientRect().width, cutRows = $all('#rpArtifacts .af-critrow .tp-tx').filter(t => t.scrollWidth > t.clientWidth + 1).length;
        check('N-Q2: maximized with 31 long criteria and no captures, the list takes what its rows need, up to 60% of the pane; the evidence keeps a readable column', [colW() > pane.getBoundingClientRect().width * 0.5 || cutRows === 0, colW() <= pw * 0.6 + 1, $1('#rpArtifacts .qa-ev').getBoundingClientRect().width >= 300, spill()], [true, true, true, []]); }
      CB.panes.maximize('right', false);
      await width(380);
      check('A2-L12: narrow again the column is gone and the row opens in place', [!!$1('#rpArtifacts .qa-ev'), !!$1('#rpArtifacts .qa.qa-evs')], [false, false]);

      {
        $1('#rpArtifacts .tp-tab[data-af-view="criteria"]').click();
        await sleep(300);
        const targets = () => $all('#rpArtifacts .af-body .af-critrow > .tp-cr, #rpArtifacts .af-body .af-tile').filter(el => el.offsetParent), stop = () => targets().filter(el => el.tabIndex === 0);
        const before = [targets().length > 1, stop().length], first = stop()[0];
        first.focus();
        key(first, 'ArrowDown');
        const moved = [stop().length, stop()[0] !== first, document.activeElement === stop()[0]];
        const at = document.activeElement.closest('.af-critrow');
        key(document.activeElement, 'Enter');
        await sleep(300);
        check('G-25: the criteria are one Tab stop; ArrowDown moves the stop with the keyboard; Enter opens the criterion it is on', [before, moved, !!at && !!$1(`#rpArtifacts .af-critrow[data-id="${at.dataset.id}"] .tp-crx`)], [[true, 1], [1, true, true], true]);
      }
      {
        // TB1: the run laid against the Ticket's criteria (CB.ticketPane.rows): each criterion under the
        // id the Ticket shows, the gate items apart under Checks, the tally counting each kind
        const SKILL = '# ACME-12 QA 5\nRun: 5\nVerdict: PASS\n\n## Criteria\n| ID | Criterion | Verdict | Evidence |\n|---|---|---|---|\n'
          + '| R-01 | (AC-1): The button sends the admin on | PASS | seen |\n| R-02 | AC-2: Members never see the button | PASS | seen |\n| GATE-1 | Lint and unit tests | PASS | make check |\n';
        const rowsHeld = CB.ticketPane.rows;
        CB.ticketPane.rows = key => (key === 'ACME-12' ? [{ id: 'AC-1', also: 'R-01', state: 'ok' }, { id: 'AC-2', also: 'R-02', state: 'ok' }] : null);
        await relist(l => { l.reports[0].markdown = SKILL; l.runs[0].live = null; });
        CB.emit('criteria', { key: 'ACME-12' });
        $1('#rpArtifacts .tp-tab[data-af-view="criteria"]').click();
        await until(() => $all('#rpArtifacts .af-critrow').length === 3, 5000);
        check('QA lists a criterion under the id the Ticket shows, its gate items apart under Checks',
          [$all('#rpArtifacts .af-critrow .tp-id').map(c => c.textContent.trim()), $all('#rpArtifacts .af-body > .pa-h').map(h => h.textContent.replace(/\s+/g, '')), text('#rpArtifacts .tp-tab[data-af-view="criteria"]'),
            text('#rpArtifacts .qa-tally'), $1('#rpArtifacts .af-critrow[data-id="R-01"] .tp-cr').title, text('#rpArtifacts .af-critrow[data-id="R-02"] .tp-tx'), text('#rpArtifacts .af-critrow[data-id="R-01"] .tp-tx')],
          [['AC-1', 'AC-2', 'GATE-1'], ['Criteria2', 'Checks1'], 'Criteria2', '2 of 2 pass · 1 of 1 checks pass', 'AC-1 · R-01 in this report', 'Members never see the button', 'The button sends the admin on']);
        CB.ticketPane.rows = rowsHeld;
      }
      {
        // TB7: a run's long note is one line cut with "…" inside the pane, right slot and bottom slot
        const NOTE = 'after the consent screen moved behind the admin check, with the members list read again from the directory and every invite re-sent once';
        await relist(l => {
          const r = l.reports[0], name = 'acme-12_after_note.png';
          r.markdown = `# ACME-12 QA 5\nRun: 5 (${NOTE})\nVerdict: PASS\n\n## Criteria\n| ID | Criterion | Verdict | Evidence | Artifacts |\n|---|---|---|---|---|\n| R-01 | The note | PASS | seen | ${name} |\n`;
          l.artifacts = [{ name, path: `${l.spaceFolder}/${name}`, url: `/api/artifacts/file?key=ACME-12&name=${name}`, thumbs: false, type: 'image/png', kind: 'image', size: 1000, modified: r.modified }];
        });
        const at = async slot => {
          CB.dock.move('artifacts', slot);
          CB.panes.show('artifacts');
          CB.artifacts.view('gallery');
          dispatchEvent(new Event('resize'));
          await until(() => !!$1('#rpArtifacts .af-sec[data-round^="qa-"] > .pa-h .tp-link') && $1('#rpArtifacts .af-sec[data-round^="qa-"] > .pa-h .tp-link').title.startsWith(NOTE), 5000);
          await sleep(100);
          const head = $1('#rpArtifacts .af-sec[data-round^="qa-"] > .pa-h'), note = head.querySelector('.tp-link'), pr = $1('#rpArtifacts').getBoundingClientRect();
          return [head.getBoundingClientRect().right <= pr.right + 0.5, head.offsetHeight, note.scrollWidth > note.clientWidth, getComputedStyle(note).textOverflow, / · /.test(note.title)];
        };
        check('a run\'s long note is cut inside the pane in the right slot: one line of 26, "…", the note and its moment in the tooltip', await at('right'), [true, 26, true, 'ellipsis', true]);
        check('and in the bottom slot', await at('bottom'), [true, 26, true, 'ellipsis', true]);
        CB.dock.move('artifacts', 'right');
      }
      check('w133c: every titled element shown at the end shows its tooltip in the app popover', await tipSweep(document), []);
      check('no uncaught errors', ERRORS, []);
    } catch (e) {
      OUT.error = String(e && e.stack || e);
    } finally {
      OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
      document.getElementById('out').textContent = JSON.stringify(OUT);
    }
  });
})();
