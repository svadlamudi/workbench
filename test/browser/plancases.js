'use strict';
// plancases.js: the browser test of the Plan tab as a stage page (plan.js's planStage, explainer.js),
// run in plan.html on overviewstub.js's workspaces and planqastub.js's plan and research of ACME-12:
// the research doc live, the flow and its view chips, the decisions navigator and a pick, the strip's
// badge, the header's Send N answers calling CB.asks.answer once with every id, and maximize /
// restore keeping the layout; and the pane on the shared anatomy (D39): its head, the tabs Document |
// Outline | Comments and the one remembered, rows opening in place, Enter going there, J / K, Esc, the
// right click, the question row, only the plan's own comments, no round strip, nothing off the edge at
// 380, 520, maximized (three columns) and docked bottom, the failed read over the stale plan and the
// empty state. It writes {cases: [{label, ok, got, want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  // views draw once a frame (CB.draws, perf r33) and headless draws no frame: each look comes after
  // the frame's drawing, as in the browser
  const frame = () => { if (window.CB && CB.draws) CB.draws.flush(); };
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while ((frame(), !fn())) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(50); } frame(); return true; }
  // upon is until for what a change sets going: it answers in the microtask of the change (upon.js)
  const upon = (fn, ms = 20000, label) => window.upon(fn, ms).then(ok => { if (!ok && label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return ok; });
  const $1 = s => document.querySelector(s);
  const $all = s => [...document.querySelectorAll(s)];
  const text = s => ($1(s) ? $1(s).textContent.trim() : null);
  const text2 = el => (el ? el.textContent.trim() : null);
  const stage = () => $1('#rpPlan .px-stage');
  const showsStage = name => { const i = CB.plan.stage(); return !!i && i.name === name && !stage().classList.contains('hidden'); };

  addEventListener('DOMContentLoaded', async () => {
    try {
      const { P } = OV;
      await until(() => READY && CB.ws.dashData() && S.pid === 'acme-12');

      CB.plan.show('ACME-12-research.md');
      await until(() => showsStage('ACME-12-research.md'));
      check('the research doc shows as being written live', text('.px-meta'), 'Research · being written live · 3 of 4 agents done');
      check('its title and lede lead, the body\'s title hidden', [text('.px-title'), text('.px-lede'), getComputedStyle($1('#rpPlan .pl-body h1')).display],
        ['Why a non-admin customer gets stuck today', 'Sign-in asks for delegated scopes only an admin can grant.', 'none']);
      check('the pane adds no level-1 heading: its title is an h2, the document\'s headings read one level down',
        [$1('#rpPlan .px-title').tagName, $all('#rpPlan h1, #rpPlan h2').filter(h => h.getClientRects().length && (h.getAttribute('aria-level') || h.tagName[1]) === '1').length, $1('#rpPlan .pl-body h2').getAttribute('aria-level')],
        ['H2', 0, '3']);
      check('its flow is drawn as swimlanes', [$all('.px-stage .fx-lane').length, $all('.px-stage .fx-node').length, $all('.px-stage .fx-edge').length], [3, 8, 5]);
      $1('#rpPlan .pl-body h2').dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      check('a section offers Ask about this part', [!!$1('#rpPlan .px-ask:not(.hidden)'), text('#rpPlan .px-ask')], [true, 'Ask about this part']);

      CB.plan.show('ACME-12-consent-plan.md');
      await until(() => showsStage('ACME-12-consent-plan.md'));
      check('the plan\'s meta line', /^Plan v1 · Approach A · 3 decisions for you · asked \w+ \d+ · 0 of 3 answered · decision 1, 2, 3 open$/.test(text('.px-meta')), true);
      {
        const path = CB.ws.active().path;
        await until(() => CB.inventory.get(path) && CB.inventory.get(path).planOpen === 3, 3000);
        check('the plan\'s open decisions are a number for where Decide… lands, and every workspace item carries it (chrome T3)',
          [CB.plan.openDecisions(path), CB.inventory.get(path).planOpen, CB.plan.openDecisions('/no/such/workspace')], [3, 3, undefined]);
      }
      check('the view chips, the default pressed', $all('.px-stage .fx-chip').map(b => [b.textContent, b.getAttribute('aria-pressed')]),
        [['Today', 'false'], ['With Approve as admin', 'true'], ['Failure paths', 'false']]);
      $all('.px-stage .fx-chip')[0].click();
      await until(() => $1('.px-stage .fx-chip[aria-pressed="true"]').textContent === 'Today');
      check('Today dims the nodes it leaves out', $all('.px-stage .fx-node[data-dim]').length, 5);

      check('the decisions navigator: a card per decision, the first open shown', [$all('.px-card').length, $1('.px-card[aria-selected="true"]').dataset.id, /^Decision 1 of 3/.test(text('.px-dhead'))], [3, 'D1', true]);
      check('the Plan strip counts the decisions without a pick', text('#rstrip [data-rtool="plan"] .vs-count'), '3');
      $all('.px-card')[1].click();
      await until(() => /^Decision 2 of 3/.test(text('.px-dhead')));
      check('a card shows its decision\'s options, recommended marked', $all('.px-opt').map(o => [o.querySelector('.px-ol').textContent, !!o.querySelector('.px-tag:not(.px-mine)')]),
        [['Global flag, off by default', true], ['No flag', false], ['Per-account flag', false]]);
      $1('.px-opt .px-pick').click();
      await until(() => !!$1('.px-opt[data-picked="true"] .px-mine'));
      check('a pick marks your pick on the option and its card', [text('.px-opt[data-picked="true"] .px-mine'), text('.px-card[data-id="D2"] .px-cs')], ['your pick', 'open · your pick: Global flag, off by default']);
      await until(() => text('#rstrip [data-rtool="plan"] .vs-count') === '2');
      check('the strip\'s count drops with a pick', text('#rstrip [data-rtool="plan"] .vs-count'), '2');
      check('Reply in my words… is offered', text('.px-reply'), 'Reply in my words…');

      await until(() => !!$1('#wshead [data-wh="primary"]'));
      check('the header\'s one primary is Send 3 answers, naming the ones left to the recommendation', [$all('#wshead [data-wh="primary"]').length, text('#wshead [data-wh="primary"]')], [1, 'Send 3 answers · 2 as recommended']);
      $1('#wshead [data-wh="primary"]').click();
      await until(() => PQ.asked.length > 0);
      await sleep(100);
      const a = PQ.asked[0] || {};
      check('Send calls CB.asks.answer once with every id', [PQ.asked.length, a.ids], [1, ['plan:ACME-12:D1', 'plan:ACME-12:D2', 'plan:ACME-12:D3']]);
      check('the choices are the pick, else the recommended option', [a.choices['plan:ACME-12:D2'].label, a.choices['plan:ACME-12:D1'].label], ['Global flag, off by default', 'Accept any age']);
      check('the plan page leads, above the comments on other documents', $1('#rpPlan .pl-doc').firstElementChild.classList.contains('px-stage'), true);
      check('the plan step note names the version', handoffutil.stepNotes('plan', { planVersion: CB.plan.stage().version }), { plan: 'v1 ready' });

      PQ.fail = true;
      const opened = [], openTerminal = CB.crew.openTerminal;
      CB.crew.openTerminal = path => opened.push(path);
      $1('#wshead [data-wh="primary"]').click();
      const failed = () => [...document.querySelectorAll('#toast > .nb[data-kind="fail"]:not(.mo-ghost)')].find(t => /did not reach the agent/.test(t.textContent));
      await until(() => !!failed());
      check('answers that did not get through say so in the app\'s failure toast, with the way to answer by hand', [failed().querySelector('.nb-t').textContent, failed().querySelector('[data-nb="go"]').textContent, !!failed().querySelector('[data-nb="copy"]')], ['3 answers did not reach the agent', 'Open agent terminal', true]);
      failed().querySelector('[data-nb="go"]').click();
      await sleep(0);
      for (const a of document.getAnimations()) if (a.effect.getTiming().iterations !== Infinity) a.finish();
      await sleep(0);
      check('Open agent terminal opens the workspace\'s agent terminal, and the toast goes', [opened, !!failed()], [[OV.P.a12], false]);
      CB.crew.openTerminal = openTerminal;
      PQ.fail = false;

      const before = stage().getBoundingClientRect().width;
      CB.panes.maximize('plan');
      await until(() => CB.panes.maximized('right'));
      const wide = stage().getBoundingClientRect().width;
      check('maximized, the Plan pane is the stage page, wider', [CB.panes.maximized('right'), CB.rp.active(), wide >= before, !stage().classList.contains('hidden')], [true, 'plan', true, true]);
      CB.panes.maximize('plan', false);
      await until(() => !CB.panes.maximized('right'));
      check('restored, the layout is as it was', [CB.rp.active(), CB.rp.visible(), Math.round(stage().getBoundingClientRect().width) === Math.round(before)], ['plan', true, true]);

      // ---- the pane on the shared anatomy (D39): head, tabs, rows that open in place, columns
      const pane = $1('#rpPlan'), root = () => $1('#rpPlan .pl'), PLAN = 'ACME-12-consent-plan.md';
      const key = (el, k, more = {}) => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...more }));
      const shown = sel => $all(sel).filter(el => el.offsetParent);
      const tab = () => root().dataset.tab;
      const rowOf = (col, t) => shown(`#rpPlan ${col} .pa-row`).find(r => r.querySelector('.tp-tx').textContent === t);
      // spill names what runs past the pane's edges (the plan's own text scrolls in its column)
      const spill = () => {
        const pr = pane.getBoundingClientRect();
        return $all('#rpPlan *').filter(el => el.offsetParent && !el.closest('.pl-body, .px-stage')).filter(el => { const r = el.getBoundingClientRect(); return r.width > 0 && (r.right > pr.right + 1 || r.left < pr.left - 1 || (r.height > 0 && r.top > pr.bottom + 1 && !el.closest('.pl-col'))); })
          .map(el => el.className || el.tagName).slice(0, 5);
      };
      const width = async w => { for (let i = 0; i < 4; i++) { setRightWidth(w); await sleep(300); if (Math.round(pane.getBoundingClientRect().width) === w) break; } CB.plan.tier(); }; // a layout pass may put the kept width back once: set it again; // the size observer is not delivered reliably in a headless page: tier() reads the size
      const pickTab = async id => { $1(`#rpPlan [data-pl-tab="${id}"]`).click(); await until(() => tab() === id); await sleep(60); };

      if (window.WIDE) {
        CB.panes.maximize('plan', true);
        dispatchEvent(new Event('resize'));
        await sleep(400);
        CB.plan.tier();
        await until(() => shown('#rpPlan .pl-ccol .pa-row, #rpPlan .pl-ocol .pa-row').length > 0);
        check(window.wide.label('Plan'), window.wide.cut(root()), []);
        { const w = sel => { const e = document.querySelector('#rpPlan ' + sel); return e ? e.getBoundingClientRect().width : 0; };
          check('Plan at 2560 maximized: the outline is no wider than a fifth of the pane and the comments, whose rows are sentences, get more than it', [w('.pl-ocol') <= root().getBoundingClientRect().width * 0.23, w('.pl-ccol') > w('.pl-ocol'), w('.pl-dcol') > 800], [true, true, true]); }
        const row = shown('#rpPlan .pl-ccol .pa-row')[0];
        if (row) { row.querySelector('.tp-cr').dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true })); await sleep(200); check(window.wide.label('Plan, a comment opened'), window.wide.cut(root()), []); }
        return;
      }
      await width(380);
      await until(() => shown('#rpPlan .pl-ccol .pa-row, #rpPlan [data-pl-tab="comments"] .tp-c').length > 0);
      check('one head: the plan\'s name without its ticket\'s key, with the menu caret, one grey chip, when it was edited', [$all('#rpPlan .tp-head').filter(el => el.offsetParent).length, text('#rpPlan .pl-head .pl-name'), !!$1('#rpPlan .pl-head button.tp-key[data-pl="pick"] .pa-ic'),
        text('#rpPlan .pl-head .tp-chip'), /^edited /.test(text('#rpPlan .pl-head .pa-age'))], [1, PLAN.replace(/^ACME-12-|\.md$/g, ''), true, 'v1', true]);
      // the frames of a resize sweep, then the pane at 380 again: the page's layout puts its kept width back a while after
      await HEADFRAMES.run(check, document.querySelector('#rpPlan'), 'Plan');
      await width(380);
      check('no round strip, no refresh or outline button, no coloured count in the head', [!!$1('#rpPlan .dc-rv'), !!$1('#rpPlan [data-pl="outline"]'), !!$1('#rpPlan .pl-head .dc-chip'), !!$1('#rpPlan .pl-head .icon-btn')], [false, false, false, false]);
      const nOutline = $all('#rpPlan .pl-ocol .pl-o').length;
      check('narrow, the tabs are Document | Outline n | Comments n, the comments the plan\'s open ones', $all('#rpPlan .pl-tabs .tp-tab').map(b => b.textContent), ['Document', `Outline${nOutline}`, 'Comments3']);
      check('a heading with comments shows their count in its gutter', $all('#rpPlan .pl-body [data-pl-n]').map(h => [h.textContent.trim(), h.dataset.plN]), [['Approach', '1'], ['D1 Approval age', '1']]);
      check('nothing runs past the pane at 380, on the Document', [Math.round(pane.getBoundingClientRect().width), spill()], [380, []]);

      await pickTab('outline');
      check('the Outline tab shows the outline alone', [shown('#rpPlan .pl-col').map(c => c.classList.contains('pl-ocol')), nOutline > 3], [[true], true]);
      const approach = () => rowOf('.pl-ocol', 'Approach');
      check('a section\'s row carries its comments as a chip of its own at the right: a button beside the row, not in it', [approach().querySelector('.pl-oc .pa-cmt').textContent, approach().dataset.st, approach().querySelector('.pl-oc').tagName, !!approach().querySelector('.tp-cr .pl-oc')], ['1', 'none', 'BUTTON', false]);
      check('no outline row holds a Show in document button, open or not', $all('#rpPlan .pl-ocol .tp-btn').map(b => b.textContent).filter(t => /Show in document/.test(t)), []);
      approach().querySelector('.pl-oc').click();
      await until(() => approach().hasAttribute('data-open'));
      check('the chip opens the section\'s comments in place and goes nowhere: each a line that goes to its comment', [tab(), approach().querySelectorAll('.tp-crx .pl-mini').length, approach().querySelector('.pl-oc').getAttribute('aria-expanded'),
        [...approach().querySelectorAll('.tp-crx .tp-btn')].map(b => b.textContent)], ['outline', 1, 'true', []]);
      check('the open row is the one picked: Fill + hairline', getComputedStyle(approach().querySelector('.tp-cr')).boxShadow !== 'none', true);
      approach().querySelector('.tp-cr').focus();
      key(approach().querySelector('.tp-cr'), 'Escape');
      await until(() => !approach().hasAttribute('data-open'));
      check('Esc closes the open row', approach().hasAttribute('data-open'), false);
      check('a row without comments has no chip and is not drawn as open', [!!rowOf('.pl-ocol', 'Steps').querySelector('.pl-oc'), rowOf('.pl-ocol', 'Steps').hasAttribute('data-open')], [false, false]);
      { // W118a: Plan rows' words cut where a word ends: the pane is watched (wordclip.js)
        const pn = document.querySelector('#rpPlan'), r = pn && [...pn.querySelectorAll('.tp-tx.wclip')].find(e => e.getClientRects().length && e.getBoundingClientRect().width > 0);
        check('W118a: a Plan row too long for it is cut where a word ends ("Name the support…", not "Name the support requ…")',
          r ? await WORDCUT.fill(pn, r, 'Name the support request that asks for the export and the reply it gets when the month has no invoices at all') : 'no row shown', { wclip: true, mid: [], cut: true });
      }
      const first = shown('#rpPlan .pl-ocol .pa-row')[0];
      first.querySelector('.tp-cr').focus();
      key(document.activeElement, 'j');
      const second = document.activeElement.closest('.pa-row');
      key(document.activeElement, 'k');
      check('J and K move over the rows', [second === shown('#rpPlan .pl-ocol .pa-row')[1], document.activeElement.closest('.pa-row') === shown('#rpPlan .pl-ocol .pa-row')[0]], [true, true]);

      const decisions = () => rowOf('.pl-ocol', 'Decisions');
      check('the decisions\' row waits on you: the question glyph, and the questions left on its chip', [decisions().dataset.st, decisions().querySelector('.pl-oc').textContent, decisions().querySelector('.pl-oc').dataset.st], ['you', '2 questions', 'you']);
      decisions().querySelector('.pl-oc').click();
      await until(() => !!decisions().querySelector('.tp-ask'));
      check('its chip opens the question in place, its answers as grey buttons', [text('#rpPlan .pl-ocol .tp-ask .tp-qh'), text('#rpPlan .pl-ocol .tp-ask p'), [...decisions().querySelectorAll('.tp-ask .tp-btn')].map(b => b.textContent)],
        ['Question for you', 'Approval age', ['Accept any age', 'Max 7 days', 'Other…']]);
      decisions().querySelectorAll('.tp-ask .tp-btn')[1].click();
      await until(() => decisions().querySelector('.pl-oc').textContent === '1 question');
      check('an answer there is a pick: one question left', [decisions().querySelector('.pl-oc').textContent, text('#rstrip [data-rtool="plan"] .vs-count')], ['1 question', '1']);
      key(decisions().querySelector('.tp-cr'), 'Escape');

      // owner-47: a click on a heading of the outline just goes there
      const steps = () => rowOf('.pl-ocol', 'Steps');
      const atSteps = () => { const box = $1('#rpPlan .pl-doc').getBoundingClientRect(), hd = $all('#rpPlan .pl-body h2').find(h => h.textContent.trim() === 'Steps'), r = hd.getBoundingClientRect(); return [r.top >= box.top - 1 && r.bottom <= box.bottom + 1, hd.classList.contains('pl-flash')]; };
      steps().querySelector('.tp-cr').click();
      await until(() => tab() === 'document' && $1('#rpPlan .pl-doc').scrollTop > 0);
      check('one click on a heading shows the Document scrolled to it, the heading marked: no row opened, no button', [tab(), $1('#rpPlan .pl-doc').scrollTop > 0, atSteps(), $all('#rpPlan .pl-ocol .pa-row[data-open]').length], ['document', true, [true, true], 0]);
      $1('#rpPlan .pl-doc').scrollTop = 0;
      await pickTab('outline');
      steps().querySelector('.tp-cr').focus();
      key(steps().querySelector('.tp-cr'), 'Enter');
      await until(() => tab() === 'document' && $1('#rpPlan .pl-doc').scrollTop > 0);
      check('Enter on a heading does the same', [tab(), atSteps()[0]], ['document', true]);

      await pickTab('comments');
      const cms = () => shown('#rpPlan .pl-ccol .pa-row').filter(r => !r.closest('details:not([open])'));
      check('Comments lists this plan\'s open threads, drafts first; the glyph says the state and the word only the round, or outdated', cms().map(r => [r.dataset.id, r.dataset.st, (r.querySelector('.tp-ev') || { textContent: '' }).textContent]),
        [['p1', 'draft', ''], ['p2', 'open', 'R1'], ['p4', 'old', 'outdated']]);
      const fold = () => $1('#rpPlan .pl-ccol details[data-fold="resolved"]');
      check('one count with its split: the tab and the head count the open ones, the resolved are folded under their own line', [text('#rpPlan [data-pl-tab="comments"] .tp-c'), !!fold() && fold().open, fold().querySelector('summary').textContent.replace(/\s+/g, ' ').trim(), $all('#rpPlan .pl-ccol details[data-fold="resolved"] .pa-row').map(r => r.dataset.id)],
        ['3', false, 'Resolved1', ['p3']]);
      {
        const strip = $1('#rpPlan .pl-doc > .dc-strip'), h1 = $1('#rpPlan .pl-body h1'), body = $1('#rpPlan .pl-body');
        check('no outdated box above the title: the outdated comment is a row of Comments, the tab\'s tooltip says the split',
          [!strip || strip.getBoundingClientRect().height === 0, !!h1 && Math.abs(h1.getBoundingClientRect().top - body.getBoundingClientRect().top) <= 1 + parseFloat(getComputedStyle(h1).marginTop), $1('#rpPlan [data-pl-tab="comments"]').title,
            !!$1('#rpPlan .pl-ccol .pa-row[data-id="p4"]'), text2($1('#rpPlan .pl-ccol .pa-row[data-id="p4"] .tp-ev'))],
          [true, true, '3 comments on this plan · 1 of them outdated', true, 'outdated']);
        // the plan picker counts the plan's comments as its tab does, the outdated one included (Z6-30)
        $1('#rpPlan button.tp-key[data-pl="pick"]').click();
        await until(() => $all('#menu .mi').length > 0);
        const counted = $all('#menu .mi').map(m => (/· (\d+) comments?/.exec(m.textContent) || [])[1]).filter(Boolean);
        check('the plan picker says as many comments as the Comments tab', [counted.includes(text('#rpPlan [data-pl-tab="comments"] .tp-c')), text('#rpPlan [data-pl-tab="comments"] .tp-c')], [true, '3']);
        hideMenu();
        // the agent's answer shows under an outdated comment in Plan too, as in Comments
        const p4 = () => $1('#rpPlan .pl-ccol .pa-row[data-id="p4"]');
        p4().querySelector('.tp-cr').click();
        await until(() => !!p4() && !!p4().querySelector('.tp-crx'), 3000);
        check('opened, an outdated comment shows the agent\'s answer under it', text2(p4().querySelector('.cm-out')), 'Folded it into the step above.');
        p4().querySelector('.tp-cr').click();
        await until(() => !!p4() && !p4().querySelector('.tp-crx'), 3000);
        // MO-panes-6: a comment that comes to the column enters; one that goes leaves as a ghost
        const p6 = () => $1('#rpPlan .pl-ccol > .pa-row[data-id="p6"]:not(.mo-ghost)');
        CB.motion.reduced(false);
        PQ.review.comments.push(PQ.cm('p6', 'ACME-12-consent-plan.md', '## Approach', 'submitted', 1, 'One more on the approach.'));
        await CB.reviews.load(PQ.space);
        await upon(() => !!p6(), 3000);
        const came = p6().getAnimations().length;
        PQ.review.comments.pop();
        await CB.reviews.load(PQ.space);
        await upon(() => !p6(), 3000);
        const ghost = $1('#rpPlan .pl-ccol > .mo-ghost');
        check('a comment that comes to the Comments column enters; one that goes leaves as a ghost', [came >= 1, !!ghost && ghost.inert], [true, true]);
        document.getAnimations().forEach(a => a.finish());
        CB.motion.reduced(null);
      }
      check('the comments on the ticket\'s other documents are not in the Plan', [$all('#rpPlan .pa-row[data-id="r1"]').length, shown('#rpPlan .dc-strip .dc-row-other').length], [0, 0]);
      cms()[0].querySelector('.tp-cr').focus();
      key(cms()[0].querySelector('.tp-cr'), ' ');
      await until(() => cms()[0].hasAttribute('data-open'));
      check('Space opens a comment in place: its words and its actions as buttons with their keys; none of them is "show"', [tab(), text('#rpPlan .pl-ccol .tp-crx .cm-words p'), [...cms()[0].querySelectorAll('.tp-crx .tp-btn')].map(b => b.textContent)],
        ['comments', 'Say why not per-user consent.', ['EditE', 'Discard']]);
      const rendered = box => (box ? [text2(box.querySelector('.cm-md code')), box.querySelectorAll('.cm-md h4').length, box.querySelectorAll('.cm-md li').length, /[#`]/.test(box.textContent)] : null);
      check('an opened plan comment renders its Markdown: its code, its heading and its list, no marks', rendered(cms()[0].querySelector('.tp-crx')), ['http.MaxBytesReader', 1, 1, false]);
      cms()[0].querySelector('.tp-cr').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 200, clientY: 200 }));
      await until(() => !!$1('.cb-menu'));
      check('a right click is the row\'s menu: the same actions', $all('.cb-menu .cb-mi .cb-mlabel').map(x => x.textContent), ['Edit', 'Discard']);
      CB.menu.close();
      check('nothing runs past the pane at 380, on Comments', spill(), []);
      CB.rp.hide();
      await sleep(100);
      CB.rp.show('plan');
      await until(() => !!root() && !!root().offsetParent);
      check('the tab picked last is the one shown again', [tab(), store.get('plan.tab.' + OV.P.a12)], ['comments', 'comments']);
      cms()[0].querySelector('.tp-cr').click();
      await until(() => tab() === 'document' && !!$1('#rpPlan .dc-thread .cb-cm[data-id="p1"].dc-cur'));
      check('a click on a comment goes to it under its passage in the Document', [tab(), !!$1('#rpPlan .dc-thread .cb-cm[data-id="p1"].dc-cur')], ['document', true]);
      // a click that comes while the tab is only just shown again waits for the Document and lands
      await pickTab('comments');
      CB.rp.hide();
      await sleep(100);
      CB.rp.show('plan');
      const early = cms()[0] || $1('#rpPlan .pl-ccol .pa-row');
      early.querySelector('.tp-cr').click();
      await until(() => tab() === 'document' && !!$1('#rpPlan .dc-thread .cb-cm[data-id="p1"].dc-cur'), 5000);
      await sleep(400); // the review read again by the show must not take the pick back
      check('a click right after the tab shows waits for the Document and lands on the comment, and stays there', [tab(), !!$1('#rpPlan .dc-thread .cb-cm[data-id="p1"].dc-cur')], ['document', true]);
      // a first read still under way: the click is kept and lands once the plan is drawn
      await pickTab('comments');
      CB.rp.hide();
      await sleep(100);
      PQ.plans = 'slow';
      CB.rp.show('plan');
      (cms()[0] || $1('#rpPlan .pl-ccol .pa-row')).querySelector('.tp-cr').click();
      await sleep(300);
      PQ.plans = '';
      if (PQ.release) PQ.release();
      await until(() => tab() === 'document' && !!$1('#rpPlan .dc-thread .cb-cm[data-id="p1"].dc-cur'), 5000);
      check('a click while the plans are still read lands once they are', [tab(), !!$1('#rpPlan .dc-thread .cb-cm[data-id="p1"].dc-cur')], ['document', true]);
      // under its passage a comment is the same shared row, not a card
      const th = () => $1('#rpPlan .dc-thread .pl-th[data-id="p1"]');
      check('in the Document a comment under its passage is the shared row: one 26px line, its glyph and word, no card chip or bare links',
        [Math.round(th().querySelector('.tp-cr').getBoundingClientRect().height), th().querySelector('.pa-row').dataset.st, (th().querySelector('.tp-ev') || { textContent: '' }).textContent, $all('#rpPlan .dc-thread .cb-cm-chip, #rpPlan .dc-thread .cb-cm-act').length, !!th().querySelector('.tp-crx')],
        [26, 'draft', '', 0, false]);
      const docTop0 = $1('#rpPlan .pl-doc').scrollTop;
      th().querySelector('.tp-cr').click();
      await sleep(100);
      check('a click opens it in place: its words, Edit with its key and Discard; the Document stays where it was',
        [!!th().querySelector('.pa-row[data-open]'), $all('#rpPlan .dc-thread .pl-th[data-id="p1"] .tp-crx .tp-btn').map(b => b.textContent), $1('#rpPlan .pl-doc').scrollTop === docTop0, tab()],
        [true, ['EditE', 'Discard'], true, 'document']);
      check('under its passage too, an opened comment renders its Markdown', rendered(th().querySelector('.tp-crx')), ['http.MaxBytesReader', 1, 1, false]);
      th().dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 200, clientY: 300 }));
      await sleep(100);
      check('a right click there is the same actions', $all('.cb-menu .cb-mi .cb-mlabel').map(x => x.textContent), ['Edit', 'Discard']);
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await sleep(50);
      th().querySelector('.tp-cr').click();
      await sleep(100);
      check('a click on the open one closes it', !!th().querySelector('.pa-row[data-open]'), false);
      check('nothing runs past the pane at 380, with the rows under their passages', spill(), []);
      key($1('#rpPlan .pl-doc'), ']');
      await until(() => tab() === 'outline');
      check('] steps to the next tab', tab(), 'outline');
      key($1('#rpPlan .pl-doc'), ']');
      await until(() => tab() === 'comments');
      check('] again steps on to Comments', tab(), 'comments');

      await width(520);
      for (const id of ['document', 'outline', 'comments']) { await pickTab(id); await width(520); check(`nothing runs past the pane at 520, on ${id}`, [Math.round(pane.getBoundingClientRect().width), spill()], [520, []]); }
      check('at 520 the tier is medium', root().dataset.tier, 'medium');
      await width(380);
      check('at 380 the tier is narrow: the tabs, one column', [root().dataset.tier, shown('#rpPlan .pl-tabs').length, shown('#rpPlan .pl-col').length], ['narrow', 1, 1]);
      const said = CB.pane.summaryOf('plan');
      check('the collapsed line, the strip icon\'s tooltip: the questions that wait on you, else the plan\'s open comments; the name said once', [/^Plan · \d+ (question|comment)s?$/.test(said), paneutil.collapsedLine('Plan', said) === said, said.length <= 24], [true, true, true]);
      await width(520);

      CB.panes.maximize('plan');
      await until(() => CB.panes.maximized('right'));
      await sleep(300);
      // wide (pa-scale): outline 320 | the plan, the comments a third column of 320 from 1100, under the plan below that
      const box = sel => { const r = $1(sel).getBoundingClientRect(); return { l: Math.round(r.left), t: Math.round(r.top), w: Math.round(r.width), b: Math.round(r.bottom) }; };
      CB.plan.tier();
      const mw = Math.round(root().getBoundingClientRect().width), o = box('#rpPlan .pl-ocol'), d = box('#rpPlan .pl-dcol'), c = box('#rpPlan .pl-ccol');
      check('maximized is the wide tier: no tabs, the outline 320 at the left, the plan, the comments on this plan', [root().dataset.tier, shown('#rpPlan .pl-tabs').length, shown('#rpPlan .pl-col').length, o.w, d.l >= o.l + o.w, shown('#rpPlan .pl-colh').map(h => h.firstChild.textContent), spill()],
        ['wide', 0, 3, 320, true, ['Outline', 'Comments'], []]);
      check(mw >= 1100 ? 'from 1100 the comments are a third column of 320, beside the plan' : 'under 1100 the comments sit under the plan, in its column',
        mw >= 1100 ? [c.w, c.l >= d.l + d.w - 1, c.t === d.t] : [c.w === d.w, c.l === d.l, c.t >= d.b - 1], [mw >= 1100 ? 320 : true, true, true]);
      // Open in editor from the maximized pane goes there (CB.pane.reveal): the pane returns to its slot
      const edOpened = [], openWas = window.openFile;
      window.openFile = path => { edOpened.push(String(path).split('/').pop()); return Promise.resolve({}); };
      let edThrew = ''; try { CB.plan.open(); } catch (e) { edThrew = String(e); }
      await sleep(300);
      check('maximized, Open in editor restores the pane and opens the plan', [edThrew, CB.panes.maximized('right'), edOpened.length], ['', false, 1]);
      window.openFile = openWas;
      CB.panes.maximize('plan', false);
      await until(() => !CB.panes.maximized('right'));
      // A2-68 in the Plan's ⋯: a row's words give way with an ellipsis, its key hint always whole
      $1('.pane-head[data-slot="right"] [data-act="menu"]').click();
      await sleep(50);
      const pmenu = $1('#menu');
      Object.assign(pmenu.style, { minWidth: '120px', maxWidth: '120px' });
      const prow = [...pmenu.querySelectorAll('.mi')].find(m => m.querySelector('.cb-mhint') && /Open in editor/.test(m.textContent));
      const pname = prow && prow.querySelector('.cb-mlabel'), phint = prow && prow.querySelector('.cb-mhint');
      check('owner A2-68 (r16, the one menu): in a narrow Plan ⋯ the words wrap, none cut, and the key hint shows whole, inside the row',
        prow && [pname.getBoundingClientRect().height > 20 ? 'wraps' : 'one line', pname.scrollWidth <= pname.clientWidth + 1, phint.textContent, phint.scrollWidth <= phint.clientWidth + 1,
          phint.getBoundingClientRect().right <= prow.getBoundingClientRect().right + 0.5],
        ['wraps', true, 'O', true, true]);
      Object.assign(pmenu.style, { minWidth: '', maxWidth: '' });
      hideMenu();

      CB.dock.move('plan', 'bottom');
      await until(() => !!pane.closest('#bpanel') && !!root().offsetParent);
      await sleep(400);
      const bw = pane.getBoundingClientRect().width;
      const bh = pane.getBoundingClientRect().height;
      CB.plan.tier();
      await sleep(100);
      const want = planutil.colsOf(paneutil.tierOf(root().getBoundingClientRect().width, root().getBoundingClientRect().height), root().getBoundingClientRect().width);
      check('docked bottom the tier is the pane\'s own size\'s, and the columns are what planutil.colsOf says of it; nothing off the edge', [root().dataset.tier, +root().dataset.cols, spill()],
        [paneutil.tierOf(root().getBoundingClientRect().width, root().getBoundingClientRect().height), want, []]);
      if (want === 2) {
        $1('#rpPlan [data-pl-tab="outline"]').click();
        await until(() => shown('#rpPlan .pl-col').some(c => c.classList.contains('pl-ocol')));
        const o2 = $1('#rpPlan .pl-ocol').getBoundingClientRect(), d2 = $1('#rpPlan .pl-dcol').getBoundingClientRect();
        check('short under 1100: the tabs are a row of Outline | Comments, which pick the left column; the plan stands beside it, both with rows to read', [getComputedStyle($1('#rpPlan .pl-tabs .tp-tabs')).flexDirection, $all('#rpPlan .pl-tabs .tp-tab').map(b => b.dataset.plTab), shown('#rpPlan .pl-col').map(c => c.className.match(/pl-[odc]col/)[0]), o2.height > 60, d2.left >= o2.right - 1, d2.width >= 200],
          ['row', ['outline', 'comments'], ['pl-ocol', 'pl-dcol'], true, true, true]);
        $1('#rpPlan [data-pl-tab="comments"]').click();
        await until(() => shown('#rpPlan .pl-col').some(c => c.classList.contains('pl-ccol')));
        check('Comments takes the left column, the plan stays', shown('#rpPlan .pl-col').map(c => c.className.match(/pl-[odc]col/)[0]), ['pl-dcol', 'pl-ccol']);
        $1('#rpPlan [data-pl-tab="outline"]').click();
        await until(() => shown('#rpPlan .pl-col').some(c => c.classList.contains('pl-ocol')));
        // the heading in view: its top inside the Document's own box, however long the layout takes
        const headIn = () => {
          const doc = $1('#rpPlan .pl-doc'), hd = [...doc.querySelectorAll('h1, h2, h3, h4')].find(x => x.textContent.trim() === 'Steps');
          if (!hd) return false;
          const d = doc.getBoundingClientRect(), r = hd.getBoundingClientRect();
          return doc.scrollTop > 0 && r.top >= d.top - 1 && r.top < d.bottom;
        };
        await until(() => !!rowOf('.pl-ocol', 'Steps'));
        rowOf('.pl-ocol', 'Steps').querySelector('.tp-cr').click();
        await until(() => { dispatchEvent(new Event('resize')); return headIn(); }, 10000);
        check('a click on a heading scrolls the plan beside it; the outline stays', [headIn(), shown('#rpPlan .pl-col').length], [true, 2]);
        {
          await sleep(50);
          const targets = () => shown('#rpPlan .pl-ocol .pa-row > .tp-cr, #rpPlan .pl-ocol details.pa-fold > summary'), stop = () => targets().filter(b => b.tabIndex === 0);
          const before = [targets().length > 1, stop().length];
          const first = stop()[0];
          first.focus();
          key(first, 'ArrowDown');
          const moved = [stop().length, stop()[0] !== first, document.activeElement === stop()[0]];
          // on to a heading of the plan below its top (the rows over them are the plan's own lines)
          for (let n = 0; n < 12; n++) { const r = document.activeElement.closest('.pa-row'); if (r && r.dataset.list === 'outline' && !r.classList.contains('pl-om') && r.querySelector('.tp-tx').textContent === 'Steps') break; key(document.activeElement, 'ArrowDown'); }
          const at = document.activeElement.closest('.pa-row');
          // the plan stands at Steps (the click above): back up the list to its first heading
          for (let n = 0; n < 12 && document.activeElement.closest('.pa-row') !== rowOf('.pl-ocol', 'Approach'); n++) key(document.activeElement, 'ArrowUp');
          const top1 = $1('#rpPlan .pl-doc').scrollTop;
          // Enter on a row is the button's own activation where the list leaves the key alone
          if (key(document.activeElement, 'Enter')) document.activeElement.click();
          await until(() => { dispatchEvent(new Event('resize')); return $1('#rpPlan .pl-doc').scrollTop !== top1; }, 10000);
          check('G-25: the outline is one Tab stop; ArrowDown moves the stop with the keyboard; Enter goes to that heading', [before, moved, !!at && $1('#rpPlan .pl-doc').scrollTop !== top1, stop().length], [[true, 1], [1, true, true], true, 1]);
        }
      }
      if (want !== 3) {
        // the bottom slot is narrower than 1100 beside the left pane: hide it so the three columns show
        const wasLeft = CB.panes.visible ? CB.panes.visible('left') : true;
        if (CB.panes.hide) CB.panes.hide('left');
        dispatchEvent(new Event('resize'));
        await sleep(400);
        const bw2 = pane.getBoundingClientRect().width;
        CB.plan.tier();
        await sleep(100);
        if (bw2 >= 1100) check('short (docked bottom, 1100 or wider): no tabs, outline 320 | the plan | the comments, nothing off the edge', [root().dataset.tier, shown('#rpPlan .pl-tabs').length, shown('#rpPlan .pl-col').length, Math.round($1('#rpPlan .pl-ocol').getBoundingClientRect().width), spill()], [bh < 420 ? 'short' : 'wide', 0, 3, 320, []]);
        else check('the bottom slot does not reach 1100 in this window: it keeps ' + root().dataset.cols + ' columns', [bw2 < 1100, +root().dataset.cols], [true, planutil.colsOf(root().dataset.tier, bw2)]);
        if (wasLeft && CB.panes.show) CB.panes.show(CB.dock.layout().left || 'project');
      }
      CB.dock.reset();
      await sleep(300);
      CB.rp.show('plan');
      await until(() => !!root().offsetParent && !pane.closest('#bpanel'));
      await width(380);

      await pickTab('document');
      PQ.plans = 'fail';
      PQ.touch();
      await until(() => !!$1('#rpPlan .pl-banner .pa-err'));
      check('a read that fails says so over the plan read before, which stays, with Try again', [text('#rpPlan .pl-banner .pa-err .l1'), text('#rpPlan .pl-banner .pa-err .why'), text('#rpPlan .pl-banner .tp-btn'), $all('#rpPlan .pl-body > *').length > 3, spill()],
        [`Cannot read ${PLAN} again`, '{"error":"the disk did not answer"}', 'Try again', true, []]);
      PQ.plans = '';
      $1('#rpPlan .pl-banner .tp-btn').click();
      await until(() => !$1('#rpPlan .pl-banner .pa-err'));
      check('Try again reads it: the failure goes', !!$1('#rpPlan .pl-banner .pa-err'), false);

      // a question whose answers are sentences, opened in an outline column 330 wide (the owner's, beside
      // the plan): each answer wraps inside the card, the card inside the column, and the outline has
      // nothing to scroll sideways
      PQ.longAsk();
      await pickTab('outline');
      $1('#rpPlan .pl-ocol').style.width = '330px';
      await until(() => !!decisions() && /^\d+ questions?$/.test(decisions().querySelector('.pl-oc').textContent) && !!decisions().querySelector('.pl-oc'));
      await until(() => { if (!decisions().querySelector('.tp-ask')) decisions().querySelector('.pl-oc').click(); const a = decisions().querySelector('.tp-ask .tp-btn:not(.tp-quiet)'); return !!a && a.textContent.length >= 140; }, 8000);
      {
        const col = $1('#rpPlan .pl-ocol'), card = decisions().querySelector('.tp-ask'), cr = card.getBoundingClientRect(), box = col.getBoundingClientRect(), opts = [...card.querySelectorAll('.tp-btn:not(.tp-quiet)')];
        const inCard = opts.map(b => { const r = b.getBoundingClientRect(); return r.right <= cr.right + 0.5 && r.left >= cr.left - 0.5 && b.scrollWidth <= b.clientWidth + 1; });
        const lines = opts.map(b => Math.round(b.getBoundingClientRect().height / parseFloat(getComputedStyle(b).lineHeight)));
        col.scrollLeft = 60;
        col.dispatchEvent(new WheelEvent('wheel', { deltaX: 120, bubbles: true, cancelable: true }));
        check('owner r8: a 330 outline\'s question with 140-character answers: each answer inside the card, two lines or more, never cut; the card inside the column; nothing to scroll sideways',
          [Math.round(box.width), opts.length >= 2, inCard.every(Boolean), lines.every(n => n >= 2), cr.right <= box.right + 0.5, col.scrollWidth === col.clientWidth, col.scrollLeft],
          [330, true, true, true, true, true, 0]);
      }
      key(decisions().querySelector('.tp-cr'), 'Escape');
      $1('#rpPlan .pl-ocol').style.width = '';
      PQ.longAsk(false);
      await pickTab('document');
      PQ.plans = 'none';
      await until(() => !!$1('#rpPlan .pl-state .pa-empty'));
      check('no plan yet: the empty state teaches where one comes from', [text('#rpPlan .pa-empty .eh'), $all('#rpPlan .pa-empty .tr').length, shown('#rpPlan .pl-wrap').length, spill()], ['No plan yet', 3, 0, []]);
      PQ.plans = '';
      await until(() => !shown('#rpPlan .pl-state .pa-empty').length && shown('#rpPlan .pl-wrap').length === 1);
      check('a plan listed again: the empty state goes and the plan shows', [shown('#rpPlan .pl-state .pa-empty').length, shown('#rpPlan .pl-wrap').length], [0, 1]);
      // a first read shows skeleton rows under a head that says what it reads
      PQ.plans = 'slow';
      CB.ws.open(OV.P.a14);
      await until(() => S.pid !== 'acme-12');
      CB.rp.show('plan');
      await until(() => !!$1('#rpPlan .pa-sks'), 5000);
      check('a first read is skeleton rows under a head with its state word, nothing off the edge', [$all('#rpPlan .pa-sk').length >= 4, text('#rpPlan .tp-status'), $1('#rpPlan .tp-status') ? $1('#rpPlan .tp-status').dataset.tone : null, spill()],
        [true, 'Looking for the plans', 'prog', []]);
      PQ.plans = '';
      if (PQ.release) PQ.release();
      await until(() => !$1('#rpPlan .pa-sks'), 5000);
      check('the skeleton goes once the plans are listed', !!$1('#rpPlan .pa-sks'), false);
      // the strip icon's tooltip is the pane's collapsed line (pa-scale): the name once, its line, its key
      const sb = $1('.vstrip [data-rtool="plan"]');
      sb.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      await until(() => $1('#pop') && !!$1('#pop').textContent, 3000);
      const tipLine = ($1('#pop') ? $1('#pop').textContent : '').split('\n')[0];
      check('the strip icon\'s tooltip is the collapsed line: the name once, then what the pane says', [tipLine.startsWith(paneutil.collapsedLine('Plan', CB.pane.summaryOf('plan'))) || !CB.pane.summaryOf('plan'), (tipLine.match(/Plan/g) || []).length <= 1 || !CB.pane.summaryOf('plan')], [true, true]);
      sb.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }));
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
