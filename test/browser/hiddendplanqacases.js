'use strict';
// hiddendplanqacases.js: w127d, the hidden-buttons sweep, for the Plan pane (plan.js) and the QA pane
// (artifacts.js), run in hiddend-planqa.html on overviewstub.js's workspaces and planqastub.js's plan,
// comments, captures and reports of ACME-12. Each case is a row of the survey
// (qa/o-chrome/w127-hidden-survey.md, section 4): the button stands in the state that used to hide it,
// off, with why as its tooltip (or its status as its label), and a click on it does nothing and asks
// the server for nothing. It writes {cases: [{label, ok, got, want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const frame = () => { if (window.CB && CB.draws) CB.draws.flush(); };
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while ((frame(), !fn())) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(20); } return true; }
  const $1 = s => document.querySelector(s);
  const $all = s => [...document.querySelectorAll(s)];
  const words = el => (el ? el.textContent.replace(/\s+/g, ' ').trim() : null);
  const key = (el, k) => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
  // off reads a control as [its words, off, its tooltip]
  const off = el => (el ? [words(el), !!el.disabled, el.getAttribute('title') || ''] : ['not drawn']);
  // CALLS counts what the page sends the server (any request but a read: the panes poll), so a click
  // on a control that is off is seen to send nothing
  let CALLS = 0, ONE_PLAN = false;
  const was = window.fetch;
  window.fetch = async (input, init) => {
    if (String((init && init.method) || (input && input.method) || 'GET').toUpperCase() !== 'GET') CALLS++;
    const url = String(input && input.url ? input.url : input), r = await was(input, init);
    if (!ONE_PLAN || !url.includes('/api/tickets/plans')) return r;
    const j = await r.clone().json();
    if (Array.isArray(j.plans)) j.plans = j.plans.filter(p => !p.research);
    return new Response(JSON.stringify(j), { status: r.status, headers: { 'Content-Type': 'application/json' } });
  };
  // quiet clicks el and says whether the page sent the server nothing in the 200ms after
  const quiet = async el => { if (!el) return 'not drawn'; const n = CALLS; el.click(); await sleep(200); return CALLS === n; };
  // menuRows reads the open menu's rows as [label, off, its second line]
  const menuRows = () => $all('.cb-menu .cb-mi').map(m => [words(m.querySelector('.cb-mlabel')), m.classList.contains('disabled'), words(m.querySelector('.cb-mdesc')) || '']);

  addEventListener('DOMContentLoaded', async () => {
    try {
      await until(() => READY && CB.ws.dashData() && S.pid === 'acme-12');
      const pane = $1('#rpPlan'), root = () => $1('#rpPlan .pl'), tab = () => root().dataset.tab;
      const width = async w => { for (let i = 0; i < 4; i++) { setRightWidth(w); await sleep(300); if (Math.round(pane.getBoundingClientRect().width) === w) break; } CB.plan.tier(); };
      const pickTab = async id => { $1(`#rpPlan [data-pl-tab="${id}"]`).click(); await until(() => tab() === id); await sleep(60); };
      const head = sel => $1(`#rpPlan .pl-head ${sel}`);
      CB.dock.reset();
      await sleep(300);
      CB.rp.show('plan');
      CB.plan.show('ACME-12-consent-plan.md');
      await until(() => !!root() && !!root().offsetParent && !!head('.pl-name'));
      await width(600);
      await until(() => !!head('[data-pl="show"]'));

      // plan.js:287 Show: nothing held, it reads "Up to date", off
      const show = head('[data-pl="show"]');
      check('plan.js:287 Show stands while nothing is held: "Up to date", off, why as its tooltip, in the head', [...off(show), !!(show && show.offsetParent)], ['Up to date', true, 'The plan shown is the latest version', true]);
      check('plan.js:287 a click on "Up to date" does nothing and sends nothing', [await quiet(show), words(head('[data-pl="show"]'))], [true, 'Up to date']);

      // plan.js:290 the plan picker: on with two plans; off with one, saying so
      const pick = () => head('button.tp-key[data-pl="pick"]');
      check('plan.js:290 with two plans the picker is on', [!!pick(), !!(pick() && pick().disabled)], [true, false]);
      ONE_PLAN = true;
      CB.rp.hide();
      await sleep(100);
      CB.rp.show('plan');
      await until(() => !!pick() && pick().disabled, 8000, 'the picker off with one plan');
      check('plan.js:290 with one plan the picker stands, off, saying so', [!!pick(), !!pick() && pick().disabled, !!pick() && /\nThis ticket has one plan$/.test(pick().title)], [true, true, true]);
      check('plan.js:290 a click on the picker with one plan opens no menu and sends nothing', [await quiet(pick()), $all('#menu:not(.hidden) .mi').length], [true, 0]);
      ONE_PLAN = false;
      CB.rp.hide();
      await sleep(100);
      CB.rp.show('plan');
      await until(() => !!pick() && !pick().disabled, 8000, 'the picker on again with two plans');
      CB.plan.show('ACME-12-consent-plan.md');
      await until(() => /consent-plan/.test(words(head('.pl-name')) || ''), 8000, 'the consent plan shown');

      // plan.js:325/338, 352/358 Edit and Discard stand on every comment, off with why
      await width(380);
      await pickTab('comments');
      const rowOf = id => $1(`#rpPlan .pl-ccol .pa-row[data-id="${id}"]`);
      await until(() => !!rowOf('p2'), 8000, 'the comment p2 in Comments');
      rowOf('p2').querySelector('.tp-cr').focus();
      key(rowOf('p2').querySelector('.tp-cr'), ' ');
      await until(() => !!rowOf('p2').querySelector('.tp-crx'));
      check('plan.js:325 an open comment\'s Edit on, Discard off saying only a draft can be, Resolve on',
        [...rowOf('p2').querySelectorAll('.tp-crx .tp-btn')].map(off), [['EditE', false, ''], ['Discard', true, 'Only a draft can be discarded'], ['Resolve', false, '']]);
      check('plan.js:325 a click on Discard of a sent comment does nothing and sends nothing', await quiet(rowOf('p2').querySelector('.tp-crx [data-act="delete"]')), true);
      const fold = $1('#rpPlan .pl-ccol details[data-fold="resolved"]');
      if (fold && !fold.open) { fold.querySelector('summary').click(); await until(() => fold.open); }
      rowOf('p3').querySelector('.tp-cr').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 200, clientY: 200 }));
      await until(() => !!$1('.cb-menu'));
      check('plan.js:338 a resolved comment\'s menu: Edit and Discard drawn, off, why as their second line; Reopen on',
        menuRows(), [['Edit', true, 'Reopen it to edit it'], ['Discard', true, 'Only a draft can be discarded'], ['Reopen', false, '']]);
      const editRow = $all('.cb-menu .cb-mi').find(m => words(m.querySelector('.cb-mlabel')) === 'Edit');
      if (editRow) editRow.click();
      await sleep(150);
      check('plan.js:338 a click on the menu\'s Edit of a resolved comment edits nothing: the tab stays Comments', tab(), 'comments');
      CB.menu.close();
      rowOf('p3').querySelector('.tp-cr').focus();
      key(rowOf('p3').querySelector('.tp-cr'), ' ');
      await until(() => !!rowOf('p3').querySelector('.tp-crx'));
      check('plan.js:352 a resolved comment opened: Edit and Discard stand off with why, Reopen on',
        [...rowOf('p3').querySelectorAll('.tp-crx .tp-btn')].map(off), [['Edit', true, 'Reopen it to edit it'], ['Discard', true, 'Only a draft can be discarded'], ['Reopen', false, '']]);
      rowOf('p3').querySelector('.tp-cr').focus();
      key(rowOf('p3').querySelector('.tp-cr'), 'e');
      await sleep(200);
      check('plan.js:358 E on a resolved comment does what its Edit does, nothing: the tab stays Comments', tab(), 'comments');

      // ---- the QA pane
      CB.panes.show('artifacts');
      await until(() => !!$1('#rpArtifacts .qa .tp-head .tp-status'));
      const lightbox = () => CB.artifacts.lightbox();
      CB.artifacts.view('criteria');
      await until(() => !!$1('#rpArtifacts .af-critrow[data-id="R-02"]'));
      const crit = id => $1(`#rpArtifacts .af-critrow[data-id="${id}"]`);
      const compare = id => crit(id) && crit(id).querySelector('.tp-crx [data-cmp]');
      crit('R-02').querySelector('.tp-cr').click();
      await until(() => !!compare('R-02'));
      check('artifacts.js:478 Compare stands on a criterion whose capture has no pair, off, saying so', off(compare('R-02')), ['Compare', true, 'Its capture has no before/after pair']);
      if (lightbox()) { key($1('#rpArtifacts .af-lb'), 'Escape'); await until(() => !lightbox(), 3000); }
      check('artifacts.js:478 a click on that Compare opens nothing and sends nothing', [await quiet(compare('R-02')), !!lightbox()], [true, false]);
      crit('R-03').querySelector('.tp-cr').click();
      await until(() => !!compare('R-03'));
      check('artifacts.js:478 a criterion with no capture: Compare off, "No capture cited"', off(compare('R-03')), ['Compare', true, 'No capture cited']);
      crit('R-01').querySelector('.tp-cr').click();
      await until(() => !!compare('R-01'));
      check('artifacts.js:478 a criterion with a before and an after: Compare on', off(compare('R-01')), ['CompareC', false, 'The before beside the after']);
      if (lightbox()) { key($1('#rpArtifacts .af-lb'), 'Escape'); await until(() => !lightbox(), 3000); }

      // artifacts.js:801/806 the report's Show: one slot, "Up to date" with nothing held or newer
      CB.artifacts.report('ACME-12-qa-4.md');
      await until(() => !!$1('#rpArtifacts .af-src .af-show'));
      const latest = $1('#rpArtifacts .af-src .af-show');
      check('artifacts.js:801/806 the report\'s Show stands: "Up to date", off, saying so', off(latest), ['Up to date', true, 'The report shown is the latest']);
      check('artifacts.js:801 a click on "Up to date" does nothing and sends nothing', await quiet(latest), true);

      // artifacts.js:1002 Open in editor and Copy path stand for a report with no file
      const paths = PQ_LISTING.reports.map(r => r.path);
      PQ_LISTING.reports.forEach(r => { delete r.path; });
      CB.artifacts.refresh();
      await until(() => $all('#rpArtifacts .qa-rbtns .tp-btn').some(b => b.disabled), 8000, 'the report\'s buttons off with no file');
      check('artifacts.js:1002 a report with no file on disk: Open in editor and Copy path stand off, saying why',
        $all('#rpArtifacts .qa-rbtns .tp-btn').map(off), [['Open in editor', true, 'This report has no file on disk'], ['Copy path', true, 'This report has no file on disk']]);
      check('artifacts.js:1002 a click on that Copy path does nothing and sends nothing', await quiet($1('#rpArtifacts .qa-rbtns [data-af="doc-path"]')), true);
      PQ_LISTING.reports.forEach((r, i) => { r.path = paths[i]; });
      CB.artifacts.refresh();
      await until(() => $all('#rpArtifacts .qa-rbtns .tp-btn').length === 2 && !$1('#rpArtifacts .qa-rbtns .tp-btn').disabled, 8000, 'the report\'s buttons on again');
      check('artifacts.js:1002 with its file back, both are on', $all('#rpArtifacts .qa-rbtns .tp-btn').map(b => b.disabled), [false, false]);

      // artifacts.js:1963 the tools stand in Swipe, off
      CB.artifacts.open('acme-12_after_requirements.png');
      await until(() => !!lightbox() && lightbox().name === 'acme-12_after_requirements.png' && !!$1('#rpArtifacts .af-lb [data-lb="tool"]'));
      const lb = lightbox();
      lb.swipeable = () => true;
      lb.setMode('swipe');
      await until(() => !!lb.swipe && $all('#rpArtifacts .af-lb [data-lb="tool"]').length === 3, 5000, 'Swipe on');
      const tools = () => $all('#rpArtifacts .af-lb [data-lb="tool"]').map(b => [b.dataset.tool, b.disabled, b.title, b.getAttribute('aria-pressed')]);
      check('artifacts.js:1963 in Swipe, Pan, Box and Point stand, off, saying why, none pressed',
        tools(), [['pan', true, 'Panning is off in Swipe: a drag moves the divider', 'false'], ['box', true, 'Drawing is off in Swipe', 'false'], ['point', true, 'Drawing is off in Swipe', 'false']]);
      const toolWas = lb.tool;
      check('artifacts.js:1963 a click on Box in Swipe picks nothing and sends nothing', [await quiet($1('#rpArtifacts .af-lb [data-lb="tool"][data-tool="box"]')), lb.tool === toolWas, !!lb.swipe], [true, true, true]);
      key($1('#rpArtifacts .af-lb'), 'Escape');
      await until(() => !lightbox(), 3000);

      // artifacts.js:2248/2251 a recording that does not play, or compared, keeps its transport off
      CB.artifacts.open('acme-12_after_flow.webm');
      await until(() => !!lightbox() && lightbox().name === 'acme-12_after_flow.webm' && !!lightbox().stages[0] && !!lightbox().stages[0].motion);
      const v = lightbox(), tr = () => $1('#rpArtifacts .af-transport');
      v.stages[0].broken = true;
      v.drawTransport();
      const transport = () => [tr().classList.contains('hidden'), tr().hasAttribute('data-off'), $all('#rpArtifacts .af-transport .icon-btn').map(b => [b.dataset.lb, b.disabled, b.title]), words(tr().querySelector('.af-time'))];
      check('artifacts.js:2248 a recording that does not play: Play, Back and Fwd stand off, saying why, "Not playing"',
        transport(), [false, true, [['play', true, 'This recording does not play'], ['back', true, 'This recording does not play'], ['fwd', true, 'This recording does not play']], 'Not playing']);
      check('artifacts.js:2248 a click on that Play does nothing and sends nothing', [await quiet($1('#rpArtifacts .af-transport [data-lb="play"]')), !!(v.stages[0].playing && v.stages[0].playing())], [true, false]);
      v.stages[0].broken = false;
      v.cmp = true;
      v.drawTransport();
      check('artifacts.js:2251 compared, the transport stands off: "Playback is off while comparing"',
        transport(), [false, true, [['play', true, 'Playback is off while comparing'], ['back', true, 'Playback is off while comparing'], ['fwd', true, 'Playback is off while comparing']], 'Not playing']);
      v.cmp = false;
      v.drawTransport();
      check('artifacts.js:2248 playable again, the transport is on', [tr().classList.contains('hidden'), tr().hasAttribute('data-off'), !!$1('#rpArtifacts .af-transport [data-lb="play"]:not(:disabled)')], [false, false, true]);
      key($1('#rpArtifacts .af-lb'), 'Escape');
      await until(() => !lightbox(), 3000);
    } catch (e) {
      OUT.error = String(e && e.stack || e);
    }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT);
  });
})();
