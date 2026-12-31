'use strict';
// ticketcases.js: the browser test of the Ticket pane (D27, ticketpane.js), run in ticket.html on
// ticketstub.js: its head (the title once, a source chip, a status word, one ⋯ menu), the four tabs
// and the one remembered per workspace, the Overview (what waits on you, the progress, the PRs with
// their checks, the hand-off), the jump to a criterion, its neutral answer buttons reaching the
// agent, the Description without the title, the Activity, no orange control, and nothing past the
// pane's edge at 380px, at the left and at the bottom. It writes {cases: [{label, ok, got, want}],
// error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(50); } return true; }
  // upon is until for what a change sets going: it answers in the microtask of the change (upon.js)
  const upon = (fn, ms = 20000, label) => window.upon(fn, ms).then(ok => { if (!ok && label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return ok; });
  const pane = () => document.querySelector('#rpTicket');
  const $1 = s => pane().querySelector(s);
  const $all = s => [...pane().querySelectorAll(s)];
  const text = s => ($1(s) ? $1(s).textContent.replace(/\s+/g, ' ').trim() : '');
  const texts = s => $all(s).map(e => e.textContent.replace(/\s+/g, ' ').trim());
  const tab = () => ($1('.tp-tab[aria-selected="true"]') || { dataset: {} }).dataset.tab;
  const click = s => { const e = typeof s === 'string' ? $1(s) : s; e.click(); };
  const states = () => $all('.tp-crit').map(r => r.dataset.st);
  const open = async path => { await CB.inventory.activate(path); await until(() => (CB.ws.active() || {}).path === path); CB.panes.show('ticket'); };
  const frame = () => sleep(60); // layout settles: headless Chrome's virtual time starves requestAnimationFrame

  // orange reports whether a computed colour is the "you act" orange or near it.
  function orange(c) {
    const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?/.exec(c || '');
    if (!m || (m[4] !== undefined && +m[4] === 0)) return false;
    const [r, g, b] = [+m[1], +m[2], +m[3]];
    return r > 200 && g > 110 && g < 200 && b < 110;
  }
  const orangeControls = () => $all('.tp :is(button, a, summary, [role="tab"], input, select)').filter(e => {
    const s = getComputedStyle(e);
    return [s.color, s.backgroundColor, s.borderTopColor, s.outlineColor, s.boxShadow].some(orange);
  }).map(e => e.className + ':' + e.textContent.trim().slice(0, 20));

  // pastEdge lists what shows past the pane's edge, clipped as its scrollers clip it.
  function pastEdge() {
    const p = pane(), pr = p.getBoundingClientRect(), bad = [];
    for (const el of p.querySelectorAll('.tp *')) {
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      let right = r.right, left = r.left;
      for (let a = el.parentElement; a && a !== p.parentElement; a = a.parentElement) {
        if (getComputedStyle(a).overflowX !== 'visible') { const q = a.getBoundingClientRect(); right = Math.min(right, q.right); left = Math.max(left, q.left); }
      }
      if (right > pr.right + 1 || left < pr.left - 1) bad.push(`${el.className}:${Math.round(right - pr.right)}`);
    }
    const body = $1('.tp-body');
    if (body.scrollWidth > body.clientWidth + 1) bad.push('the body scrolls sideways');
    for (const t of $all('.tp-tab')) if (t.scrollWidth > t.clientWidth + 1) bad.push(`tab ${t.dataset.tab} is cut`);
    return bad.slice(0, 6);
  }
  async function everyTabFits(label) {
    const bad = {};
    for (const id of ['overview', 'criteria', 'description', 'activity']) { CB.ticketPane.show(id); await frame(); const b = pastEdge(); if (b.length) bad[id] = b; }
    check(label, bad, {});
  }

  async function head() {
    check('the head: the key, a grey source chip, and where the ticket is in the workspace header\'s word (its stage, not the ledger\'s lane)', [text('.tp-key'), text('.tp-chip'), text('.tp-status'), text('.tp-status') === steputil.stageWord(CB.inventory.all().find(x => x.key === 'nt-export-retries'))], ['nt-export-retries', 'Local', 'Ship', true]);
    check('the title shows once', [texts('.tp-title'), pane().textContent.split('Export retries: fixes from the full-repo review').length - 1], [['Export retries: fixes from the full-repo review'], 1]);
    check('the tabs, Overview first', [texts('.tp-tab'), tab()], [['Overview', 'Criteria7/10', 'Description', 'Activity'], 'overview']);
    check('the tabs carry stable ids', $all('.tp-tabs > button[data-tab]').map(b => b.dataset.tab), ['overview', 'criteria', 'description', 'activity']);
    check('no More button, no Copy split, no refresh button: one ⋯', [$all('.dd-copy, [data-act="more"], [data-act="dd-reload"], .dd-acts').length, $all('.tp-head [data-act="tp-menu"]').length], [0, 1]);
  }

  // textEdges are the left edges, to the pixel, where the words of an open menu's rows start (T2-B,
  // Z6-16: one, the layout items' icons in the menu's column and not in their words)
  const textEdges = () => [...new Set([...document.querySelectorAll('#menu .cb-mi .cb-mlabel')].map(l => {
    const t = document.createTreeWalker(l, NodeFilter.SHOW_TEXT, { acceptNode: n => (n.textContent.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP) }).nextNode(), r = document.createRange();
    r.selectNodeContents(t);
    return Math.round(r.getClientRects()[0].left);
  }))];
  async function menu() {
    const slot = ['left', 'right', 'bottom'].find(sl => CB.panes.active(sl) === 'ticket');
    const headMenu = document.querySelector(`.pane-head[data-slot="${slot}"] [data-act="menu"]`);
    const visible = b => b.getClientRects().length > 0;
    check('docked, the pane has one ⋯: its slot head\'s; its own is hidden', [visible(headMenu), $all('.tp-head [data-act="tp-menu"]').filter(visible).length], [true, 0]);
    headMenu.click();
    await until(() => !document.querySelector('#menu').classList.contains('hidden'));
    const all = [...document.querySelectorAll('#menu .mi')].map(m => m.textContent.replace(/\s+/g, ' ').trim());
    check('the one menu ends with the pane\'s layout items, after the ticket\'s', [all.some(l => /^Reset pane sizes/.test(l)), all.findIndex(l => /^Refresh/.test(l)) < all.findIndex(l => /^Reset pane sizes/.test(l))], [true, true]);
    const items = [...document.querySelectorAll('#menu .mi')].map(m => [m.dataset.mid, (m.querySelector('.cb-mlabel') || m).textContent]);
    check('the ticket\'s items end with Copy ticket, Copy key and Refresh, each with its id', items.filter(([id]) => ['copy-ticket', 'copy-key', 'copy-link', 'open-jira', 'refresh'].includes(id)).slice(-3), [['copy-ticket', 'Copy ticket'], ['copy-key', 'Copy key'], ['refresh', 'Refresh']]);
    check('it holds what the ticket offers: Start session…', items.some(([id]) => id === 'start-session'), true);
    check('it has no Details…', items.some(([, label]) => /^Details/.test(label)), false);
    check('T2-B: the one menu starts every row\'s words at one left edge, its layout items with the ticket\'s', [textEdges().length, all.some(l => /^Move to/.test(l))], [1, true]);
    check('T2-B: the layout items keep the ids the user\'s order holds them by, their words as a slug', items.filter(([, label]) => /^(Move to|Layout for|Reset)/.test(label)).map(([id, label]) => id === label.toLowerCase().replace(/[^a-z0-9]+/g, '-')), items.filter(([, label]) => /^(Move to|Layout for|Reset)/.test(label)).map(() => true));
    check('the menu is the list menu.ticket', document.querySelector('#menu').dataset.order, 'menu.ticket');
    const calls = CALLS.length;
    [...document.querySelectorAll('#menu .mi')].find(m => m.dataset.mid === 'refresh').click();
    await until(() => CALLS.slice(calls).some(c => c.startsWith('GET /api/tickets/docs')));
    check('Refresh reads the docs again', CALLS.slice(calls).some(c => c.startsWith('GET /api/tickets/docs')), true);
    // perf2: the docs read again name the answer held; the server's 304 keeps it, and the pane draws
    // what it drew (the criteria come from the brief in the docs)
    const docs = () => TAGGED.filter(([k]) => k === 'GET /api/tickets/docs');
    await until(() => docs().length >= 2 && docs().at(-1)[1] === 304, 3000);
    await frame();
    check('perf2: Refresh reads the docs naming the answer held, and on the 304 the pane keeps them', [docs().at(-1)[1], !!docs().at(-1)[2], $all('.tp-segi').length], [304, true, 10]);
  }

  async function overview() {
    await until(() => states.length >= 0 && $all('.tp-segi').length === 10 && !!$1('.tp-who[data-who="you"]'));
    check('Next: the item that needs you, then what the agent is on', texts('.tp-ov .tp-sec:first-child .tp-row .tp-who'), ['You', 'Agent']);
    check('the item that needs you names its criterion', /^Answer R-06: Retry a 503 with Retry-After too\?/.test(text('.tp-ov .tp-row .tp-t')), true);
    check('the progress bar, a segment per criterion', $all('.tp-segi').map(s => s.dataset.st), ['ok', 'ok', 'ok', 'ok', 'ok', 'you', 'ok', 'run', 'ok', 'open']);
    check('w133c: each criterion\'s segment shows its tooltip in the app popover', await tipEach('.tp-segi'), [true, []]);
    check('N of M verified', text('.tp-sum'), '7 of 10 verified · 1 agent · 1 question · 1 open');
    check('the PRs with their checks, then the plan: the whole row goes there, an arrow and no "Open"', texts('.tp-pr, .tp-plan'), ['api #412 · Retry policy for every exporterCI passed', 'web #198 · Export form: no column tickedCI running', 'plan-v2']);
    {
      // N-T7: where the server says what holds a PR, the row says that, as the Merge tab does
      CB.today = CB.today || {};
      const inboxWas = CB.today.inbox, urlOf = sel => $all(sel).map(a => a.getAttribute('href'));
      const [apiURL, webURL] = urlOf('.tp-pr');
      CB.today.inbox = () => ({ mine: [{ url: apiURL, reasons: [{ code: 'changes-requested', who: ['rev'] }] }, { url: webURL, reasons: [{ code: 'ready-to-merge' }] }] });
      CB.ticketPane.show('criteria'); await frame(); CB.ticketPane.show('overview'); await frame();
      const said = texts('.tp-pr').map(t => t.replace(/^.*?(ticked|exporter)/, ''));
      check('a PR row says what the server says holds it, Ready once it can merge; never a bare "Open"', [/^changes requested/i.test(said[0]), said[1], said.some(t => t === 'Open')], [true, 'Ready', false]);
      if (inboxWas) CB.today.inbox = inboxWas; else delete CB.today.inbox;
      CB.ticketPane.show('criteria'); await frame(); CB.ticketPane.show('overview'); await frame();
    }
    if (typeof prsutil !== 'undefined') {
      // N-T7: a PR the inbox does not list still says where it stands, by the Merge tab's own rule
      // over what the board says GitHub last said of it
      const stand = () => texts('.tp-pr').map(t => t.replace(/^.*?(ticked|exporter)/, ''));
      PR_READ.api = { read: true, reviewDecision: 'CHANGES_REQUESTED', checks: 'green', mergeable: 'MERGEABLE', mergeState: 'BLOCKED' };
      PR_READ.web = { read: true, reviewDecision: 'APPROVED', approved: true, checks: 'green', mergeable: 'MERGEABLE', mergeState: 'CLEAN' };
      CB.dash.refresh();
      await until(() => /changes requested/i.test(stand()[0] || ''), 4000);
      check('a PR the inbox does not list says what holds it from what GitHub last said, Approved once it can merge', stand(), ['Changes requested', 'Approved']);
      delete PR_READ.api; delete PR_READ.web;
      CB.dash.refresh();
      await until(() => /^CI/.test(stand()[0] || ''), 4000);
      check('a PR GitHub was never read for says its checks, as before', stand(), ['CI passed', 'CI running']);
    }
    check('the criteria line is one button to the Criteria tab, not a link beside it', [$1('.tp-ov .tp-go').tagName, $1('.tp-ov .tp-go').dataset.tab, $all('.tp-ov .tp-link').length], ['BUTTON', 'criteria', 0]);
    check('the hand-off is a section of the Overview: when it was written, the changes per repo, Walk the change; no run-on "What ships" beside the repos, no second criteria table',
      [/^Hand-off/.test(text('.tp-ho .tp-h')), !!$1('.tp-ho .tp-hwhen'), $all('.tp-repos tr').map(r => r.cells[0].textContent + ' ' + r.cells[1].textContent), !!$1('.tp-ships'), $all('#rpTicket .ho-acc, #rpTicket .qs-acc').length, text('.tp-ho [data-ho="walk"]')],
      [true, true, ['api 7 files', 'web 2 files'], false, 0, 'Walk the change']);
    check('w133c: when the hand-off was written shows its tooltip in the app popover', await tipEach('.tp-ho .tp-hwhen'), [true, []]);
    {
      // a path the hand-off names: the file's name, a link that opens it beside the pane
      const cell = $1('.tp-repos td:last-child'), was = cell.innerHTML, openWas = window.openFile, opened = [];
      cell.innerHTML = handoffutil.inlineHTML('Ships `/home/you/code/spaces/ACME-12/api/retry.go:12`');
      window.openFile = (path, opts) => { opened.push([path, opts && opts.line]); return Promise.resolve(); };
      const a = $1('.tp-repos .ho-file');
      a.click();
      await sleep(50);
      check('a file the hand-off names by its path shows as its name, the path in the tooltip; a click opens it at its line', [a.textContent, a.title, opened], ['retry.go:12', '/home/you/code/spaces/ACME-12/api/retry.go', [['/home/you/code/spaces/ACME-12/api/retry.go', 11]]]);
      window.openFile = openWas;
      cell.innerHTML = was;
    }
    check('a repo\'s name and its files never wrap', $all('.tp-repos td:first-child, .tp-repos td:nth-child(2)').every(td => getComputedStyle(td).whiteSpace === 'nowrap'), true);
    const tp = $1('.tp-head').closest('.tp'), page = $1('.ho-page');
    check('the head leads the pane at every tier: nothing of the hand-off stands above it, and its question is not asked twice (Next asks it)',
      [tp.firstElementChild.classList.contains('tp-head'), !page || (tp.contains(page) && page.classList.contains('hidden')), !!$1('#rpTicket > .ho-page')], [true, true, false]);
    if (!window.WIDE) await HEADFRAMES.run(check, document.querySelector('#rpTicket'), 'Ticket');
  }

  async function jump() {
    click('.tp-ov [data-tp="jump"]');
    await until(() => tab() === 'criteria');
    const row = $1('.tp-crit[data-id="R-06"]'), box = $1('.tp-body').getBoundingClientRect(), r = row.getBoundingClientRect();
    check('Answer jumps to the Criteria tab at R-06, open and in view', [tab(), row.hasAttribute('data-open'), r.top >= box.top - 1 && r.bottom <= box.bottom + 1], ['criteria', true, true]);
    check('the keyboard is on its first answer', document.activeElement && document.activeElement.textContent, 'Retry 503 too');
    check('ten one-line rows, a state each', states(), ['ok', 'ok', 'ok', 'ok', 'ok', 'you', 'ok', 'run', 'ok', 'open']);
    check('rows are one line', $all('.tp-cr').every(b => b.getBoundingClientRect().height <= 27), true);
    check('the questioned row opened itself with neutral answers', texts('.tp-crit[data-id="R-06"] .tp-ask .tp-btn'), ['Retry 503 too', 'Only 429', 'Answer…']);
    {
      // owner r8: the same question card (paneutil.ask) as the Plan outline's, its answers sentences, in
      // a pane 300 wide: each answer wraps inside the card, the card inside the pane, nothing to scroll sideways
      const tp = $1('.tp-crit[data-id="R-06"]').closest('.tp'), body = $1('.tp-body'), opts = $all('.tp-crit[data-id="R-06"] .tp-ask .tp-btn:not(.tp-quiet)'), was = opts.map(b => b.textContent);
      tp.style.width = '300px';
      opts.forEach((b, i) => { b.textContent = `${i ? 'Keep it a failure so the model retries; fix only the mention count and leave the old files where they are' : 'Report success with a Warn, keep the undeleted old files on the post, charge the hit to the next run'} and say which files stayed behind`; });
      await frame();
      const card = $1('.tp-crit[data-id="R-06"] .tp-ask').getBoundingClientRect(), tr = tp.getBoundingClientRect();
      const fit = opts.map(b => { const r = b.getBoundingClientRect(); return r.right <= card.right + 0.5 && b.scrollWidth <= b.clientWidth + 1 && r.height > 30; });
      body.scrollLeft = 60;
      check('owner r8: at 300 a question\'s 140-character answers wrap inside its card, the card inside the pane, and the pane has nothing to scroll sideways',
        [fit.every(Boolean), card.right <= tr.right + 0.5, body.scrollWidth <= body.clientWidth, body.scrollLeft], [true, true, true, 0]);
      opts.forEach((b, i) => { b.textContent = was[i]; });
      tp.style.width = '';
      await frame();
    }
    click('.tp-cr[data-id="R-01"]');
    await frame();
    check('a row expands in place: its whole text and its verdict', [/export_bundle\.PASS/.test(text('.tp-crit[data-id="R-01"] .tp-crx').replace(/\s/g, '')) || /export_bundle/.test(text('.tp-crit[data-id="R-01"] .tp-crx')), /PASS · verified by qa-3/.test(text('.tp-crit[data-id="R-01"] .tp-evl'))], [true, true]);
    click('.tp-cr[data-id="R-01"]');
    await frame();
    check('and folds again', !!$1('.tp-crit[data-id="R-01"] .tp-crx'), false);
  }

  async function colours() {
    check('no control in the pane is orange', orangeControls(), []);
    $1('.tp-ask .tp-btn').focus();
    check('nor is the focused answer', orangeControls(), []);
    check('orange only marks the question', [getComputedStyle($1('.tp-crit[data-id="R-06"] .tp-g')).color, getComputedStyle($1('.tp-crit[data-id="R-01"] .tp-g')).color].map(orange), [true, false]);
  }

  async function answers({ nt }) {
    click($all('.tp-crit[data-id="R-06"] .tp-ask .tp-btn')[2]);
    const bottomWas = CB.panes.active('bottom'), shownWas = CB.panes.shown ? CB.panes.shown('bottom') : null;
    await until(() => !!document.querySelector('#wshead .ask-composer textarea'));
    const box = document.querySelector('#wshead .ask-composer textarea');
    check('Answer… on a hand-off question opens the answer box in place, with the keyboard, on the question; nothing lands on the terminal',
      [document.activeElement === box, /R-06/.test(document.querySelector('#wshead .ask-composer').textContent), !!document.querySelector('.land-compose'), !!CB.landing.shown(), CB.panes.active('bottom') === bottomWas], [true, true, false, false, true]);
    box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    click($all('.tp-crit[data-id="R-06"] .tp-ask .tp-btn')[1]);
    await until(() => ANSWERS.length === 1);
    check('an answer button sends its option to the agent', ANSWERS.map(a => [a.ids, a.choices, a.key]), [[['s-r06'], [1], 'nt-export-retries']]);
    check('an answer button answers in place: no terminal composer, the bottom pane as it was', [!!document.querySelector('.land-compose'), !!CB.landing.shown(), CB.panes.active('bottom') === bottomWas, (CB.panes.shown ? CB.panes.shown('bottom') : null) === shownWas], [false, false, true, true]);
    check('the workspace stays in front', (CB.ws.active() || {}).path, nt);
  }

  async function others() {
    CB.ticketPane.show('description');
    await until(() => !!$1('.tp-md h2'));
    check('Description: the brief rendered, without the title and the key line', [$all('.tp-md h1').length, text('.tp-md h2'), /Key: nt-export/.test(text('.tp-md')), $all('.tp-md li').length >= 10], [0, 'Acceptance criteria', false, true]);
    CB.ticketPane.show('activity');
    await until(() => $all('.tp-evt').length >= 3);
    check('Activity: the workspace\'s recent events, newest first', texts('.tp-evt .tp-et').slice(0, 3), ['Wiring the quota deny reply.', 'You: Keep the generic deny for the other rules.', 'Ran go test ./api/quota/...']);
  }

  async function remembered({ nt, a12 }) {
    CB.ticketPane.show('activity');
    await open(a12);
    await until(() => text('.tp-key') === 'ACME-12' && !!$1('.tp-status'));
    check('another workspace opens on its own tab, Overview', [tab(), text('.tp-chip'), text('.tp-status'), $1('.tp-status').title], ['overview', 'Jira', 'Implement', 'Stage · Jira: In Progress']);
    await until(() => /alex/.test(text('.tp-meta')));
    check('a Jira ticket: who has it and its epic, under the title', text('.tp-meta'), 'alex · Epic ACME-3 Export reliability');
    CB.ticketPane.show('criteria');
    await until(() => $all('.tp-crit').length === 2);
    check('its criteria come from the description, numbered, all open', [texts('.tp-id'), states()], [['AC-1', 'AC-2'], ['open', 'open']]);
    CB.ticketPane.show('description');
    await until(() => !!$1('.tp-md p'));
    check('its description drops the heading that repeats the title', $all('.tp-md h1').length, 0);
    await open(nt);
    await until(() => text('.tp-key') === 'nt-export-retries');
    check('back, the first workspace shows the tab it was left on', tab(), 'activity');
    await open(a12);
    await until(() => text('.tp-key') === 'ACME-12');
    check('and the other its own', tab(), 'description');
    check('the tabs are kept in the store, per workspace', store.get('ticket.tabs', {}), { 'nt-export-retries': 'activity', 'ACME-12': 'description' });
    CB.ticketPane.show('activity');
    await until(() => !!$1('.tp-chead .tp-ago'));
    const when = $1('.tp-chead .tp-ago');
    check('a Jira comment\'s time is in the shared format, the moment whole in its tooltip', [/^(now|\d+[mh] ago|[A-Z][a-z]{2} \d\d:\d\d|[A-Z][a-z]{2} \d{1,2}( \d{4})?)$/.test(when.textContent), !!when.title], [true, true]);
    CB.ticketPane.show('description');
    await open(nt);
    await until(() => text('.tp-key') === 'nt-export-retries');
    check('the criteria the pane last drew for a ticket stay readable while it shows another (QA lays its run against them)', (CB.ticketPane.rows('ACME-12') || []).map(r => r.id), ['AC-1', 'AC-2']);
  }

  // ---- the pane's Try again: the board hands the pane a retry that reads the ticket's issue and docs again
  async function retry() {
    const draw = CB.ticketPane.draw, asked = [], real = window.fetch;
    let ctx = null;
    CB.ticketPane.draw = (box, c) => { ctx = c; return draw(box, c); };
    CB.dash.refresh();
    await until(() => !!ctx, 4000);
    CB.ticketPane.draw = draw;
    window.fetch = (url, ...rest) => { asked.push(String(url && url.url || url)); return real(url, ...rest); };
    if (ctx && typeof ctx.retry === 'function') ctx.retry();
    await until(() => asked.some(u => /docs|jira|brief/.test(u)), 2000);
    window.fetch = real;
    check('the board hands the Ticket pane a retry, which fetches what the pane shows again', [!!ctx && typeof ctx.retry, asked.some(u => /docs|jira|brief/.test(u))], ['function', true]);
  }

  async function docks() {
    setRightWidth(380);
    await until(() => Math.round(pane().getBoundingClientRect().width) <= 380, 4000);
    check('docked right at 380px', Math.round(pane().getBoundingClientRect().width), 380);
    await everyTabFits('nothing passes the pane\'s edge at 380px, on any tab');
    setRightWidth(600);
    await frame();
    await everyTabFits('nor at 600px');
    CB.dock.move('ticket', 'bottom');
    CB.panes.show('ticket');
    await until(() => CB.panes.active('bottom') === 'ticket' && !!document.querySelector('#bpanel #rpTicket .tp'), 4000);
    await frame();
    const tabs = $all('.tp-tab').map(t => Math.round(t.getBoundingClientRect().left));
    check('docked bottom, the tabs stand in a column at the left', [new Set(tabs).size, $1('.tp-tabs').getBoundingClientRect().right <= $1('.tp-body').getBoundingClientRect().left + 1], [1, true]);
    check('and the title joins the head line', Math.abs($1('.tp-title').getBoundingClientRect().top - $1('.tp-key').getBoundingClientRect().top) < 8, true);
    await everyTabFits('nothing passes the pane\'s edge docked bottom');
    CB.panes.hide('right');
    CB.ticketPane.show('overview');
    await until(() => pane().getBoundingClientRect().width >= 760, 4000);
    await frame();
    const cols = $all('.tp-ov > .tp-col').map(c => Math.round(c.getBoundingClientRect().top));
    check('with room, the bottom Overview is side by side', [new Set(cols).size, $all('.tp-ov > .tp-col').length], [1, 3]);
    await everyTabFits('nothing passes the edge of the wide bottom pane');
    CB.dock.move('ticket', 'left');
    CB.panes.show('ticket');
    await until(() => CB.panes.active('left') === 'ticket' && !!document.querySelector('#sidebar #rpTicket .tp'), 4000);
    await frame();
    await everyTabFits('nothing passes the pane\'s edge docked left');
    CB.dock.move('ticket', 'right');
    CB.panes.show('ticket');
    await until(() => CB.panes.active('right') === 'ticket', 4000);
  }

  // write puts the findings so far into #out: a phase that never ends leaves the ones before it, and where it stopped.
  const write = error => { document.getElementById('out').textContent = JSON.stringify({ ...OUT, error, passed: `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}` }, null, 1); };

  addEventListener('DOMContentLoaded', async () => {
    try {
      write('stopped before the app was ready');
      const { P } = TICKET;
      await until(() => READY && CB.ws.dashData() && S.pid === 'nt');
      await until(() => CB.inventory.get(P.nt) && CB.inventory.get(P.a12));
      notifyutil.LIFE.hold = 1; // the answers' holds go at once here
      CB.panes.show('ticket');
      await until(() => !!$1('.tp-title') && !!$1('.tp-repos'));
      if (window.WIDE) {
        CB.panes.maximize('ticket', true);
        dispatchEvent(new Event('resize'));
        await sleep(400);
        for (const t of $all('.tp-tab')) { t.click(); await sleep(200); check(window.wide.label(`Ticket, ${t.dataset.tab}`), window.wide.cut(pane()), []); }
        return;
      }
      check('the hand-off\'s lines never end a sentence with ".;", and no criterion is an empty row', [/\.;/.test(text('.tp-repos')), $all('.tp-crit .tp-tx').filter(e => !e.textContent.trim()).length], [false, 0]);
      // one Tab stop a list: the criteria, the PRs, the plan's rows; the arrows move the stop within one
      {
        CB.ticketPane.show('criteria');
        await until(() => $all('.tp-crits .tp-cr').length > 1);
        const crs = () => $all('#rpTicket .tp-body .tp-crits .tp-cr'), stops = () => crs().filter(b => b.tabIndex === 0).length;
        const first = crs()[0];
        first.focus();
        first.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
        check('the criteria are one Tab stop; ArrowDown moves it to the next row, End to the last, Home back',
          [stops(), document.activeElement === crs()[1], crs()[1].tabIndex, first.tabIndex,
            (crs()[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true })), document.activeElement === crs()[crs().length - 1]),
            (document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true })), document.activeElement === crs()[0]), stops()],
          [1, true, 0, -1, true, true, 1]);
        CB.ticketPane.show('overview');
        await until(() => !!$1('#rpTicket .tp-body .tp-repos'));
        const lists = ['.tp-pr', '.tp-plan'].map(sel => $all('#rpTicket .tp-body ' + sel)).filter(l => l.length);
        check('on the Overview each list (PRs, plan rows) is one Tab stop', lists.map(l => l.filter(b => b.tabIndex === 0).length), lists.map(() => 1));
        // maximized at 1280 the Overview's columns are ~400px: the hand-off's note goes under its repo
        // and files at the column's width, and no code name is broken over two lines
        CB.panes.maximize('ticket', true);
        dispatchEvent(new Event('resize'));
        await until(() => { dispatchEvent(new Event('resize')); return $1('#rpTicket .tp-repos').getBoundingClientRect().width > 0 && getComputedStyle($1('#rpTicket .tp-repos tr')).display === 'flex'; }, 3000);
        const tbl = $1('#rpTicket .tp-repos'), note = $1('#rpTicket .tp-repos td:last-child'), line = parseFloat(getComputedStyle(note).lineHeight) || 18;
        check('maximized, a hand-off repo\'s note takes the column\'s width under its repo and files; no code name breaks mid-word',
          [note.getBoundingClientRect().width >= tbl.getBoundingClientRect().width - 2, note.getBoundingClientRect().top > $1('#rpTicket .tp-repos td').getBoundingClientRect().top, $all('#rpTicket .tp-repos code').filter(c => c.getClientRects().length > 1 && c.getBoundingClientRect().width < tbl.getBoundingClientRect().width - 40).length], [true, true, 0]);
        CB.panes.maximize('ticket', false);
        dispatchEvent(new Event('resize'));
        await sleep(200);
      }
      // a hand-off whose Acceptance is id | verdict | evidence: the rows say the criterion (the plan's
      // words, else QA's), never the verdict; one nothing describes is its id and its verdict
      {
        const box = document.createElement('div'), d = (name, markdown) => ({ name, path: '/docs/' + name, markdown, modified: new Date().toISOString() });
        const handoff = '# ACME-98 hand-off\n\n## Acceptance\n\n| ID | Verdict | Evidence |\n|---|---|---|\n| R-01 | PASS (QA 4; flag-off leg QA 7) | qa-4 |\n| R-02 | PASS (simulated) | unit |\n| R-04 | PARTIAL (QA 9) | qa-9 |\n| R-09 | PASS | unit |\n';
        const plan = '# Plan\n\n## Requirements\n\n- **R-01**: The consent step lists the scopes asked for.\n- R-02: The button goes to the org consent.\n- R-04: A declined consent says why.\n';
        const kept = store.get('ticket.tabs', null);
        document.body.appendChild(box);
        CB.ticketPane.draw(box, { key: 'ACME-98', title: 'A ticket', status: { jira: '', category: '', ledger: '' }, issue: { description: '## Acceptance criteria\n- The admin sees the consent step\n' }, docs: { handoff: d('ACME-98-review.md', handoff), brief: null, feedback: [], qa: [], plans: [d('ACME-98-plan.md', plan)], research: [] }, brief: null, ticket: null, path: '', loading: false, stamp: '', synced: 0, mdInto: () => {}, time: () => '' });
        box.querySelector('[data-tab="criteria"]').click();
        const rows = [...box.querySelectorAll('.tp-crit')].map(r => [r.dataset.id, r.querySelector('.tp-tx').textContent, (r.querySelector('.tp-vd') || {}).textContent || '']);
        check('a hand-off table without the criteria\'s words: each row says the criterion from the plan, a row nothing describes its id and its verdict as a verdict',
          rows, [['AC-1', 'The admin sees the consent step', ''], ['R-01', 'The consent step lists the scopes asked for', ''], ['R-02', 'The button goes to the org consent', ''], ['R-04', 'A declined consent says why', ''], ['R-09', ticketpaneutil.BARE, 'PASS']]);
        check('no row reads a verdict as its criterion', rows.some(r => /^(PASS|PARTIAL|FAIL)/.test(r[1])), false);
        box.remove();
        store.set('ticket.tabs', kept);
      }
      // the ticket's criteria (AC-n) and the hand-off's rows for the same requirements (R-0n): one row
      // each under the ticket's id with the hand-off's verdict, counted once; the question names its words
      {
        const box = document.createElement('div'), d = (name, markdown) => ({ name, path: '/docs/' + name, markdown, modified: new Date().toISOString() });
        const handoff = '# ACME-97 hand-off\n\n## Acceptance\n\n| ID | Verdict | Evidence |\n|---|---|---|\n| R-01 | PASS (QA 4) | qa-4 |\n| R-02 | PASS | unit |\n| R-03 | PARTIAL (QA 9) | qa-9 |\n';
        const plan = '# Plan\n\n## Requirements\n\n- **R-01**: The "Before you connect" page lists what the admin needs.\n- R-02: the button goes to the org consent\n- R-03: Logs name the account that asked.\n';
        const kept = store.get('ticket.tabs', null);
        document.body.appendChild(box);
        CB.ticketPane.draw(box, { key: 'ACME-97', title: 'A ticket', status: { jira: '', category: '', ledger: '' }, issue: { description: '## Acceptance criteria\n- The "Before you connect" page lists what the admin needs\n- The button goes to the org consent.\n' }, docs: { handoff: d('ACME-97-review.md', handoff), brief: null, feedback: [], qa: [], plans: [d('ACME-97-plan.md', plan)], research: [] }, brief: null, ticket: null, path: '', loading: false, stamp: '', synced: 0, mdInto: () => {}, time: () => '' });
        box.querySelector('[data-tab="criteria"]').click();
        const rows = [...box.querySelectorAll('.tp-crit')].map(r => [r.dataset.id, r.dataset.st, / \(R-0\d in the hand-off\) /.test(r.querySelector('.tp-cr').title)]);
        check('a requirement listed by the ticket and again by the hand-off under its own id is one row, the ticket\'s id with the hand-off\'s verdict; the rest stay',
          [rows, ticketpaneutil.progressOf(ticketpaneutil.statesOf({ criteria: ticketpaneutil.criteriaOf('## Acceptance criteria\n- a b c d e\n'), acceptance: [{ id: 'R-01', title: 'A b c d e', state: 'pass', text: 'PASS' }] })).verified],
          [[['AC-1', 'ok', true], ['AC-2', 'ok', true], ['R-03', 'open', false]], '1 of 1 verified']);
        // the skill's form: the hand-off's ID cell names the criterion, "R-02 (AC-2)", and has no words
        // of its own; the plan's line leads with the same reference. Still one AC-2 row, and no row's
        // words are a reference.
        {
          const skill = '# ACME-96 hand-off\n\n## Acceptance\n\n| ID | Verdict | Evidence |\n|---|---|---|\n| R-02 (AC-2) | PASS | unit |\n| R-05 | PASS | unit |\n';
          const skillPlan = '# Plan\n\n## Requirements\n\n- R-02 (AC-2): The button goes to the org consent\n- R-05 (AC-9): A line for the audit log\n';
          const box2 = document.createElement('div');
          document.body.appendChild(box2);
          CB.ticketPane.draw(box2, { key: 'ACME-96', title: 'A ticket', status: { jira: '', category: '', ledger: '' }, issue: { description: '## Acceptance criteria\n- The admin sees the consent step\n- The button goes to the org consent.\n' }, docs: { handoff: d('ACME-96-review.md', skill), brief: null, feedback: [], qa: [], plans: [d('ACME-96-plan.md', skillPlan)], research: [] }, brief: null, ticket: null, path: '', loading: false, stamp: '', synced: 0, mdInto: () => {}, time: () => '' });
          box2.querySelector('[data-tab="criteria"]').click();
          const crit = [...box2.querySelectorAll('.tp-crit')];
          check('a hand-off ID cell "R-02 (AC-2)" with no words folds into AC-2, state ok; no row\'s words start with a reference',
            [crit.filter(r => r.dataset.id === 'AC-2').map(r => r.dataset.st), crit.map(r => r.querySelector('.tp-tx, .tp-t') ? r.querySelector('.tp-tx, .tp-t').textContent.trim() : '').filter(t => t.startsWith('(')), crit.map(r => r.dataset.id)],
            [['ok'], [], ['AC-1', 'AC-2', 'R-05']]);
          box2.remove();
          // N-U7: while the issue's description is still being read the pane says no count and no
          // ids (the hand-off's R-05 alone would read "1/1", then "2/3" once AC-1 and AC-2 land)
          const box3 = document.createElement('div');
          document.body.appendChild(box3);
          const base = { key: 'ACME-95', title: 'A ticket', status: { jira: '', category: '', ledger: '' }, docs: { handoff: d('ACME-95-review.md', skill), brief: null, feedback: [], qa: [], plans: [], research: [] }, brief: null, ticket: null, path: '', stamp: '', synced: 0, mdInto: () => {}, time: () => '' };
          CB.ticketPane.draw(box3, { ...base, issue: { summary: 'A ticket' }, loading: true });
          box3.querySelector('.tp-tab[data-tab="criteria"]').click();
          const early = [box3.querySelector('.tp-tab[data-tab="criteria"]').textContent, box3.querySelectorAll('.tp-crit').length, CB.ticketPane.ready('ACME-95')];
          CB.ticketPane.draw(box3, { ...base, issue: { summary: 'A ticket', description: '## Acceptance criteria\n- The admin sees the consent step\n- The button goes to the org consent.\n' }, loading: false });
          box3.querySelector('.tp-tab[data-tab="criteria"]').click();
          check('until the criteria are read the Ticket says no count and no ids; then the whole list', [early, [box3.querySelector('.tp-tab[data-tab="criteria"]').textContent, [...box3.querySelectorAll('.tp-crit')].map(r => r.dataset.id), CB.ticketPane.ready('ACME-95')]],
            [['Criteria', 0, false], ['Criteria2/3', ['AC-1', 'AC-2', 'R-05'], true]]);
          {
            // MO-panes-8: a verdict that lands fades the criterion's glyph in and counts the tally
            CB.pane.counts(box3);
            const desc = '## Acceptance criteria\n- The admin sees the consent step\n- The button goes to the org consent.\n';
            const passed = skill.replace('| R-05 | PASS | unit |', '| R-05 | PASS | unit |\n| AC-1 | PASS | e2e |');
            CB.motion.reduced(false);
            CB.ticketPane.draw(box3, { ...base, docs: { ...base.docs, handoff: d('ACME-95-review.md', passed) }, issue: { summary: 'A ticket', description: desc }, loading: false });
            await upon(() => box3.querySelector('.tp-crit[data-id="AC-1"] .tp-g')?.dataset.st === 'ok');
            const g = box3.querySelector('.tp-crit[data-id="AC-1"] .tp-g'), c = box3.querySelector('.tp-tab[data-tab="criteria"] .tp-c');
            check('a verdict that lands: the criterion\'s glyph fades in as ok, the tally counts to its new number',
              [g.dataset.st, g.getAnimations().length >= 1, c.textContent, (c.querySelector('[data-s]') || c).getAnimations().length >= 1], ['ok', true, '3/3', true]);
            document.getAnimations().forEach(a => a.finish());
            CB.motion.reduced(null);
          }
          box3.remove();
        }
        const parsed = handoffutil.parseHandoff(handoff);
        check('the question about a partial criterion names it in the row\'s words, never only its id and verdict',
          handoffutil.openQuestion(parsed, id => ticketpaneutil.wordsFor(ticketpaneutil.statesOf({ criteria: [], acceptance: parsed.acceptance, named: ticketpaneutil.criteriaOf(plan) }), id)).text,
          'R-03: Logs name the account that asked is partial (QA 9)');
        {
          // the hand-off's R-02 is the ticket's AC-2 (the list shows AC-2): the question names AC-2, R-02 beside it
          const crit = ticketpaneutil.criteriaOf('## Acceptance criteria\n- The "Before you connect" page lists what the admin needs\n- The button goes to the org consent.\n');
          const acc = [{ id: 'R-01', title: 'The "Before you connect" page lists what the admin needs', state: 'pass', text: 'PASS', evidence: '' }, { id: 'R-02', title: 'Org consent redirect', state: 'partial', text: 'PARTIAL (QA 9)', evidence: 'covers ' + crit[1].id }];
          const list = ticketpaneutil.statesOf({ criteria: crit, acceptance: acc }), q = handoffutil.openQuestion({ questions: [], acceptance: acc }, id => ticketpaneutil.wordsFor(list, id), id => ticketpaneutil.shownId(list, id));
          check('a question on a criterion the list folded names the id the list shows, the hand-off\'s own beside it; a row whose evidence names the criterion is that criterion',
            [list.map(r => [r.id, r.also]), q.ref, q.shown, q.text, typeof CB.ticketPane.shown, CB.ticketPane.shown('R-77')],
            [[[crit[0].id, 'R-01'], [crit[1].id, 'R-02']], 'R-02', crit[1].id, `${crit[1].id} (R-02): Org consent redirect is partial (QA 9)`, 'function', 'R-77']);
        }
        check('the small controls take 24px of clicks: the buttons by their reach, the Jira link by its height', [[...box.querySelectorAll('.tp-btn')].every(b => b.classList.contains('hit'))], [true]);
        box.remove();
        store.set('ticket.tabs', kept);
      }
      // the one answer state: a server out of reach is one sentence and Try again over what was read, never the cause
      {
        const box = document.createElement('div'), ctx = views => ({ key: 'ACME-99', title: 'A ticket', status: { jira: '', category: '', ledger: '' }, issue: null, docs: null, brief: null, ticket: null, path: '', loading: false, stamp: '', synced: 0, mdInto: () => {}, time: () => '', ...views });
        let asked = 0;
        const tabsKept = store.get('ticket.tabs', null);
        document.body.appendChild(box);
        CB.ticketPane.draw(box, ctx({ issueError: 'Failed to fetch', docsError: 'Failed to fetch', retry: () => { asked++; } }));
        const down = box.querySelector('.pa-down');
        check('the server out of reach: one sentence and Try again, the cause never shown', [down ? down.querySelector('b').textContent : '', box.querySelectorAll('.pa-down').length, /failed to fetch/i.test(box.textContent)], [connutil.WORDS.title, 1, false]);
        if (down) down.querySelector('[data-pa="retry"]').click();
        check('Try again asks again', asked, 1);
        CB.ticketPane.draw(box, ctx({ issueError: 'jira: 500 from upstream' }));
        box.querySelector('.tp-tab[data-tab="description"]').click();
        check('a failure the server answered with says its cause, not the unreachable sentence', [box.querySelectorAll('.pa-down').length, /500 from upstream/.test(box.textContent)], [0, true]);
        CB.ticketPane.draw(box, ctx({ key: 'ACME-98', loading: true }));
        box.querySelector('.tp-tab[data-tab="description"]').click();
        const early = box.querySelectorAll('.pa-sks').length;
        await sleep(paneutil.LOADING_AFTER + 120);
        check('a first read shows nothing at first, then skeleton rows once it is slow', [early, box.querySelectorAll('.pa-sks').length > 0], [0, true]);
        box.remove();
        store.set('ticket.tabs', tabsKept);
      }
      for (const phase of [head, menu, overview, jump, colours, answers, others, remembered, docks, retry]) { OUT.phase = phase.name; write(`stopped in ${phase.name} at ${Math.round(performance.now())} ms`); await phase(P); }
      delete OUT.phase;
    } catch (err) { OUT.error = String((err && err.stack) || err); } finally {
      check('w133c: every titled element shown at the end shows its tooltip in the app popover', await tipSweep(document), []);
      check('the page threw no error', ERRORS, []);
      write(OUT.error);
    }
  });
})();
