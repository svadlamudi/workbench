'use strict';
// newsessioncases.js: the browser tests of the Review row, run in newsession.html (run.mjs). New Ticket
// Session opens with Auto picked on both sides, whatever was picked before, each stop's tip the
// profile's text; a click picks a stop, the arrow keys move along the stops without wrapping and Home
// and End go to the ends, the stop picked the one Tab reaches, its focus ring showing; a pick other
// than Auto makes a click beside the dialog take it away at once, asking nothing, its Undo bringing it
// back as it was; a press beside New Ticket Session or Start Ticket Session with something typed
// does the same, the Undo giving the keyboard back to the field typed in, Esc reaching the dialog
// again; the session's request carries the level picked,
// Auto none, on the Jira ticket side (POST /api/sessions/ticket) and the No ticket side (POST
// /api/sessions/local); the hint's tip says the line the first message gets; the
// Agent tab's fill picks its stop; Start Ticket Session has the row too, a pick other than Auto making
// a click beside it go with an Undo, its level going to POST /api/jira/start; the starts the Agent tab's cards
// apply (CB.dash.startSession and createItem) send the level to each route, Auto none; and a start
// whose session died opens New Ticket Session filled in with its options, which Replace sends; a drop
// of a no-ticket item waiting in To Do on a working lane only moves it there, opening no dialog and
// starting nothing; its own Start Session opens New Ticket Session for it on the No ticket side, its
// brief's title, criteria and guidance read-only and its options filled in, whose Start opens its
// workspace and terminal, leaving the board, and moves it to Research. The plan options: the Planner and Plan rows after
// Model and Effort, Plan's stops and tips as Review's, Planner's effort a slider disabled at default
// while the session plans, running default then the planner's efforts, named beside it and in its
// aria-valuetext, a switch of planner clamping it (ultra to Fable's max), the session resetting it;
// each dialog opening on the defaults, a pick making a click beside go with an Undo; the options in
// the hint's tip and in each start's request, the Agent tab's fill and a brief's options filling the
// rows. It
// writes {cases: [{label, ok, got, want}], error} into #out.
(async () => {
  const OUT = { cases: [] };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 8000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(20); } return true; }
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  // views draw once a frame (CB.draws, perf r33); a look right after an action comes after its frame
  const settleDraws = () => { if (window.CB && CB.draws) CB.draws.flush(); };

  const dialog = () => $('.modal.dash-new');
  const group = () => $('.dn-review', dialog());
  const stops = () => [...group().querySelectorAll('[data-review]')];
  // picked is the stop checked, the stops Tab reaches and the one focused.
  const picked = () => ({ checked: stops().filter(b => b.getAttribute('aria-checked') === 'true').map(b => b.dataset.review),
    tabbable: stops().filter(b => b.tabIndex === 0).map(b => b.dataset.review), focused: document.activeElement && document.activeElement.dataset.review || '' });
  const key = name => group().dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }));
  const posted = path => POSTS.filter(p => p.path === path).map(p => p.body);
  // ASIDE is what a session dialog says as a click beside it or Esc takes it away with what was typed
  // (CB.modal.aside), asking nothing; undoAside runs that Undo, which brings it back as it was
  const ASIDE = 'Closed the ticket session: what you typed is dropped';
  const asides = () => NOTES.filter(n => n.kind === 'undo' && n.text === ASIDE).length;
  const undoAside = async () => { TOAST_ACTS.filter(a => a.label === 'Undo' && a.text === ASIDE).pop().run(); await sleep(0); };

  async function open(prefill = '', fill = null) {
    CB.dash.newTicketSession(prefill, fill);
    await until(() => dialog());
  }
  const close = () => { if (dialog()) $('.btn.cancel', dialog()).click(); };

  async function board() {
    CB.dash.show();
    CB.dash.setView('board');
    CB.dash.refresh();
    await until(() => CB.dash.data());
  }

  // ---- the row: Auto picked as the dialog opens, the stops in order, Auto set apart, the tips
  async function row() {
    await open('PROJ-5');
    const g = group();
    check('the Review row is a radio group named Review effort, just after the Plan row', [g.getAttribute('role'), g.getAttribute('aria-label'),
      !!g.closest('.dn-field').previousElementSibling.querySelector('.dn-plan'), g.closest('.dn-field').querySelector('label').textContent],
    ['radiogroup', 'Review effort', true, 'Review']);
    check('its stops read Auto, then Light to Max, each a radio', stops().map(b => [b.textContent, b.getAttribute('role')]),
      [['Auto', 'radio'], ['Light', 'radio'], ['Medium', 'radio'], ['High', 'radio'], ['Max', 'radio']]);
    check('Auto is picked as the dialog opens, the stop Tab reaches', picked(), { checked: ['auto'], tabbable: ['auto'], focused: '' });
    check('each stop\'s tip is the profile\'s text', stops().map(b => b.title), ["The session picks the review from the change's risk",
      'The lightest review, for trivial changes such as copy or a colour', 'A moderate review', 'A thorough review', 'The most thorough review']);
    const [auto, light] = stops().map(b => b.getBoundingClientRect());
    check('Auto is set apart from the levels', light.left - auto.right >= 8, true);
    check('the row shows on the No ticket side too', (() => { $('[data-mode="local"]', dialog()).click(); return !!group().getClientRects().length; })(), true);
    close();
  }

  // ---- keys: the arrows move along the stops, stopping at the ends; Home and End; a click picks
  async function keys() {
    await open('PROJ-5');
    check('the options are folded under Options while all are on their defaults, its line showing their values', [$('.dn-options', dialog()).open, $('.dn-options .wm-disc-r', dialog()).textContent],
      [false, 'Model default · Effort default · Review auto · Plan auto · Planner session · Planner effort default']);
    $('.dn-options', dialog()).open = true;
    stops()[0].focus();
    const seen = [];
    for (const k of ['ArrowRight', 'ArrowRight', 'End', 'ArrowRight', 'ArrowLeft', 'Home', 'ArrowLeft', 'ArrowDown', 'ArrowUp']) {
      key(k);
      seen.push(picked().checked[0] + (picked().focused === picked().checked[0] ? '' : ' (not focused)'));
    }
    check('the arrow keys move along the stops, Home and End to the ends, none wrapping round', seen,
      ['light', 'medium', 'max', 'max', 'high', 'auto', 'auto', 'light', 'auto']);
    check('a key moves the stop Tab reaches with it', picked().tabbable, ['auto']);
    key('End');
    check('the focus ring shows on the stop the keys reached, white', /rgba\(255, 255, 255, 0\.45\)/.test(getComputedStyle(document.activeElement).boxShadow.replace(/color\(srgb 1 1 1 \/ ([\d.]+)\)/g, 'rgba(255, 255, 255, $1)')), true);
    check('New session has the one anatomy, L wide and centred: icon tile, ✕, Cancel with esc, Research only and the one orange action with ⌘↵', wmAnatomy(dialog()),
      { tile: true, title: true, x: true, red: false, buttons: [['Cancel', 'cancel', 'Esc'], ['Research only', 'secondary', ''], ['Start', 'action', '⌘↵']], coloured: 1, width: 640, inside: true, centred: true });
    check('the menu item, the title and the button are one name: New ticket workspace… opens New ticket workspace, whose action is Start',
      [wbutil.newMenuItems()[0].label, dialog().querySelector('h2').textContent, dialog().querySelector('.btn.ok').textContent.replace(/\s*⌘.*$/, '')], ['New ticket workspace…', 'New ticket workspace', 'Start']);
    stops()[2].click();
    check('a click picks a stop', picked(), { checked: ['medium'], tabbable: ['medium'], focused: 'medium' });
    close();
  }

  // ---- dirty: with a pick other than Auto, a click beside the dialog takes it away at once with an
  // Undo, asking nothing; on Auto it just closes
  async function dirty() {
    await open();
    ASKED.length = 0;
    const was = asides();
    stops()[3].click();
    $('#modalBack').click();
    check('with High picked, a click beside the dialog closes it at once with an Undo, asking nothing', [asides() - was, !!dialog(), ASKED.length], [1, false, 0]);
    await undoAside();
    check('its Undo brings it back as it was, High picked', [!!dialog(), picked().checked], [true, ['high']]);
    key('Home');
    $('#modalBack').click();
    check('back on Auto, a click beside it closes it at once, with no Undo', [asides() - was, !!dialog()], [1, false]);
    await open();
    stops()[1].click();
    dialog().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    check('Esc with Light picked closes it at once too, with an Undo, asking nothing', [asides() - was, !!dialog(), ASKED.length], [2, false, 0]);
  }

  // press presses the mouse on el and lets it go, a click; a press the page leaves be takes the keyboard
  // to the page's body, as the browser does on a press on what takes no keyboard
  function press(el) {
    if (el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, detail: 1 })) && document.activeElement) document.activeElement.blur();
    el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, detail: 1 }));
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
  }

  // ---- a press beside a dialog something was typed in leaves the keyboard in the field typed in:
  // Cancel gives it back there, and Esc, typed where the keyboard is, reaches the dialog again
  async function pressBeside() {
    const esc = () => (document.activeElement || document.body).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    // Esc gives the keyboard back to what opened the dialog, also when that was redrawn meanwhile
    const opener = document.createElement('button');
    opener.dataset.qaOpener = 'new';
    document.body.appendChild(opener);
    opener.focus();
    await open('', { mode: 'jira' });
    const redrawn = opener.cloneNode(true);
    opener.replaceWith(redrawn);
    esc();
    await until(() => !dialog());
    check('Esc on New ticket workspace gives the keyboard back to its opener, the one drawn again in its place', [!!dialog(), document.activeElement === redrawn], [false, true]);
    redrawn.remove();
    await open('', { mode: 'jira' });
    const tk = $('.tk', dialog());
    tk.focus();
    document.execCommand('insertText', false, 'PROJ-12');
    press($('#modalBack'));
    check('typed in New ticket workspace, a press beside it closes it at once, asking nothing', [!!dialog(), !!CB.confirm.showing()], [false, false]);
    await undoAside();
    check('its Undo brings it back with what was typed, the keyboard in the field', [!!dialog(), tk.value, document.activeElement === tk], [true, 'PROJ-12', true]);
    esc();
    check('Esc then reaches the dialog, which closes', !!dialog(), false);
    CB.dash.start('PROJ-9');
    await until(() => $('.modal.dash-start'));
    const m = $('.modal.dash-start'), extra = $('.extra', m);
    extra.focus();
    document.execCommand('insertText', false, 'Only the copy.');
    press($('#modalBack'));
    check('typed in Start Ticket Session, a press beside it closes it at once, asking nothing', [m.isConnected, !!CB.confirm.showing()], [false, false]);
    await undoAside();
    check('its Undo brings it back with what was typed, the keyboard in the field', [m.isConnected, extra.value, document.activeElement === extra], [true, 'Only the copy.', true]);
    esc();
    check('Esc then reaches the dialog, which closes', m.isConnected, false);
    if (m.isConnected) $('.btn.cancel', m).click();
  }

  // ---- the requests: the level picked goes with the session's start, Auto none, on each side
  async function requests() {
    await open('PROJ-7');
    stops()[1].click();
    check('the hint\'s tip is the first message, the review effort\'s line in it', $('.tk-hint [title]', dialog()).title, '/ticket:ticket PROJ-7\n\nReview effort: light');
    POSTS.length = 0;
    $('.ok', dialog()).click();
    await until(() => posted('sessions/ticket').length);
    check('Start session sends the level picked to POST /api/sessions/ticket', posted('sessions/ticket').map(b => [b.ticket, b.review]), [['PROJ-7', 'light']]);
    await until(() => !dialog());
    await open('PROJ-8');
    check('the dialog opens on Auto again, whatever was picked last', picked().checked, ['auto']);
    POSTS.length = 0;
    $('.ok', dialog()).click();
    await until(() => posted('sessions/ticket').length);
    check('with Auto it sends no review effort', posted('sessions/ticket').map(b => [b.ticket, 'review' in b]), [['PROJ-8', false]]);
    await until(() => !dialog());

    await open('', { mode: 'local', title: 'Fix the copy', start: false });
    stops()[2].click();
    $('.nt-start', dialog()).click();
    check('the No ticket side\'s tip says the level too', [...dialog().querySelectorAll('.nt-hint [title]')].at(-1).title, '/ticket:ticket nt-fix-the-copy\n\nReview effort: medium');
    $('.nt-start', dialog()).click();
    POSTS.length = 0;
    $('.ok', dialog()).click();
    await until(() => posted('sessions/local').length);
    check('Add to To Do sends the level picked to POST /api/sessions/local', posted('sessions/local').map(b => [b.title, b.start, b.review]), [['Fix the copy', false, 'medium']]);
    await until(() => !dialog());
  }

  // ---- the Agent tab's fill picks a stop; an unknown one leaves Auto
  async function fill() {
    await open('PROJ-5', { mode: 'jira', review: 'max' });
    check('fill.review picks its stop', picked().checked, ['max']);
    close();
    await open('', { mode: 'local', title: 'Fix the copy', review: 'thorough' });
    check('an unknown fill.review leaves Auto', picked().checked, ['auto']);
    close();
  }

  // ---- Start Ticket Session has the row, asks before a click beside it drops a pick, and sends its
  // level to POST /api/jira/start
  async function startDialog() {
    CB.dash.start('PROJ-9');
    await until(() => $('.modal.dash-start'));
    let m = $('.modal.dash-start');
    check('Start Ticket Session opens on Auto too', [!!$('.dn-review', m), $('.dn-review [aria-checked="true"]', m).dataset.review], [true, 'auto']);
    ASKED.length = 0;
    $('#modalBack').click();
    settleDraws();
    check('on Auto with nothing typed, a click beside it closes it at once', [ASKED.length, !!$('.modal.dash-start')], [0, false]);
    CB.dash.start('PROJ-9');
    await until(() => $('.modal.dash-start'));
    m = $('.modal.dash-start');
    $('.dn-review [data-review="high"]', m).click();
    $('#modalBack').click();
    check('with High picked, a click beside it closes it at once with an Undo', [!!$('.modal.dash-start'), !!CB.confirm.showing()], [false, false]);
    await undoAside();
    check('its Undo brings it back, High picked', [!!$('.modal.dash-start'), $('.dn-review [aria-checked="true"]', m).dataset.review], [true, 'high']);
    POSTS.length = 0;
    $('.ok', m).click();
    await until(() => posted('jira/start').length);
    check('its Start session sends the level to POST /api/jira/start', posted('jira/start').map(b => [b.key, b.review]), [['PROJ-9', 'high']]);
    await until(() => !$('.modal.dash-start'));
  }

  // ---- the starts the Agent tab's cards apply (startSession, createItem) pass the level on to the
  // route each start takes, Auto none
  async function flows() {
    const start = async (key, opts, path) => {
      POSTS.length = 0;
      const r = await CB.dash.startSession(key, opts);
      return [r.ok, posted(path).map(b => [b.ticket || b.key, b.review])];
    };
    check('a no-ticket item\'s start sends the level to POST /api/sessions/local', await start('nt-fix-the-copy', { review: 'max' }, 'sessions/local'),
      [true, [['nt-fix-the-copy', 'max']]]);
    check('a board ticket\'s start sends it to POST /api/sessions/ticket', await start('PROJ-5', { review: 'light' }, 'sessions/ticket'), [true, [['PROJ-5', 'light']]]);
    check('an issue to do sends it to POST /api/jira/start', await start('PROJ-11', { review: 'high' }, 'jira/start'), [true, [['PROJ-11', 'high']]]);
    check('Auto sends none', await start('PROJ-5', { review: 'auto' }, 'sessions/ticket'), [true, [['PROJ-5', undefined]]]);
    const create = async opts => {
      POSTS.length = 0;
      const r = await CB.dash.createItem(opts);
      return [r.ok, posted('sessions/local').map(b => [b.title, b.start, b.review])];
    };
    check('a new no-ticket item sends its level to POST /api/sessions/local', await create({ title: 'Fix the copy', review: 'medium', start: false }),
      [true, [['Fix the copy', false, 'medium']]]);
    check('and none for Auto', await create({ title: 'Fix the copy', review: 'auto', start: false }), [true, [['Fix the copy', false, undefined]]]);
  }

  // ---- a start whose session died opens New Ticket Session with the start's options, Replace sending them
  async function deadStart() {
    POSTS.length = 0;
    const r = await CB.dash.startSession('PROJ-6', { model: 'opus', effort: 'high', review: 'light', extra: 'Only the copy.' });
    await until(() => dialog());
    check('a start whose session died opens New ticket workspace for its key', [r.ok, $('.tk', dialog()).value], [false, 'PROJ-6']);
    check('filled in with the start\'s model, effort, review effort and extra instructions',
      [$('.dn-model', dialog()).value, $('.effort', dialog()).value, picked().checked, $('.extra', dialog()).value], ['opus', 'high', ['light'], 'Only the copy.']);
    $('.ok', dialog()).click();
    await until(() => $('.ok', dialog()).textContent === 'Replace session' && !$('.ok', dialog()).disabled);
    $('.ok', dialog()).click();
    await until(() => posted('sessions/ticket').length === 3);
    const sent = ['PROJ-6', 'opus', 'high', 'light', 'Only the copy.'];
    check('its Start, then Replace, start it again with them', posted('sessions/ticket').map(b => [b.ticket, b.model, b.effort, b.review, b.extra, !!b.replace]),
      [[...sent, false], [...sent, false], [...sent, true]]);
    await until(() => !dialog());
  }

  // ---- a no-ticket item dropped on a working lane only moves; its own Start Session opens New Ticket Session, its brief's options filled in
  async function ntDrop() {
    await board();
    const card = $('.bcard[data-id="t:nt-tidy-docs"]');
    const to = $(`.ep-col[data-sec="${CSS.escape(card.closest('.ep-col').dataset.sec)}"][data-lane="implementing"]`);
    const dt = new DataTransfer();
    const shown = [], opened = [];
    CB.term = { size: () => ({ cols: 120, rows: 32 }), show: (name, opts) => shown.push([name, !!(opts && opts.keepDashboard)]) };
    CB.ws = { openTicket: (key, path) => opened.push([key, path]), open() {} };
    POSTS.length = 0;
    card.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
    await sleep(30);
    to.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
    await until(() => posted('tickets/status').length);
    await sleep(60);
    check('the drop only moves the item: no dialog, no session', [!!dialog(), posted('tickets/status').map(b => [b.key, b.status]), posted('sessions/ticket').length, posted('sessions/local').length],
      [false, [['nt-tidy-docs', 'implementing']], 0, 0]);
    POSTS.length = 0;
    CB.dash.start('nt-tidy-docs');
    await until(() => dialog() && $('.dn-model', dialog()).value);
    check('its own start opens New ticket workspace for the item and starts nothing', [!!dialog(), $('.tk', dialog()).value, POSTS.length], [true, 'nt-tidy-docs', 0]);
    check('on the No ticket side', $('[data-mode="local"]', dialog()).getAttribute('aria-checked'), 'true');
    check('showing its brief\'s title, criteria and guidance, read-only, and no Start a session now',
      [...['.nt-title', '.nt-acs', '.nt-guide'].map(s => [$(s, dialog()).value, $(s, dialog()).readOnly]), !!$('.nt-start', dialog()).getClientRects().length],
      [['Tidy the docs', true], ['no dead links\none style', true], ['Start with the README.', true], false]);
    check('its Start button reads Start', $('.ok', dialog()).textContent, 'Start');
    check('filled in with its brief\'s model, effort and review effort', [$('.dn-model', dialog()).value, $('.effort', dialog()).value, picked().checked], ['sonnet', 'high', ['light']]);
    check('and its plan options', [planState().plan, planState().planner, planState().effort.text], ['high', 'codex', 'ultra']);
    const asked = ASKED.length;
    $('#modalBack').click();
    check('the brief\'s options are no typing: a click beside it closes it at once', [ASKED.length - asked, !!dialog()], [0, false]);
    to.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt })); // no drag: nothing
    CB.dash.start('nt-tidy-docs');
    await until(() => dialog() && $('.dn-model', dialog()).value);
    $('.ok', dialog()).click();
    await until(() => posted('tickets/status').length);
    check('its Start starts the session with them', posted('sessions/ticket').map(b => [b.ticket, b.model, b.effort, b.review, b.plan, b.planner, b.plannerEffort]),
      [['nt-tidy-docs', 'sonnet', 'high', 'light', 'high', 'codex', 'ultra']]);
    check('and opens its workspace and terminal, leaving the board', [opened, shown], [[['nt-tidy-docs', '/ws/nt-tidy-docs']], [['nt-tidy-docs-1', false]]]);
    check('then moves it to Research', posted('tickets/status').map(b => [b.key, b.status]), [['nt-tidy-docs', 'research']]);
    delete CB.term;
    delete CB.ws;
  }

  // ---- the plan options: Planner and Plan rows, the planner's effort slider
  const plan = () => $('.dn-plan', dialog());
  const plannerStops = () => [...$('.dn-planner', dialog()).querySelectorAll('[data-planner]')];
  const range = () => $('.dn-pe-range', dialog());
  // planState is what the rows show: the plan effort and planner checked, and the slider's state
  const planState = (m = dialog()) => ({
    plan: $('.dn-plan [aria-checked="true"]', m).dataset.plan, planner: $('.dn-planner [aria-checked="true"]', m).dataset.planner,
    effort: { disabled: $('.dn-pe-range', m).disabled, value: $('.dn-pe-range', m).value, max: $('.dn-pe-range', m).max,
      text: $('.dn-pe-range', m).getAttribute('aria-valuetext'), name: $('.dn-pe-name', m).textContent },
  });
  const slide = to => { range().value = String(to); range().dispatchEvent(new Event('input', { bubbles: true })); };
  const off = { disabled: true, value: '0', max: '0', text: 'default', name: 'default' };

  async function planRows() {
    await open('PROJ-5');
    const fields = [...dialog().querySelectorAll('.dn-options .dn-field')].map(f => f.querySelector(':scope > label').textContent);
    check('Model, Effort, then Planner, Plan and Review, one row each', [fields, !!$('.dn-planner', dialog()).closest('.dn-field').previousElementSibling.matches('.dn-modelwarn')],
      [['Model', 'Effort', 'Planner', 'Plan', 'Review'], true]);
    const eff = $('.dn-effort', dialog());
    check('Effort is the same switch as Plan and Review: Default, then the levels, no native select', [eff.getAttribute('role'), [...eff.querySelectorAll('[role="radio"]')].map(b => b.textContent), dialog().querySelectorAll('.dn-options select').length],
      ['radiogroup', ['Default', 'Low', 'Medium', 'High', 'X-high', 'Max'], 0]);
    eff.querySelector('[data-effort="high"]').click();
    check('a click picks its level, read as the field\'s value', [eff.value, eff.querySelector('[aria-checked="true"]').textContent], ['high', 'High']);
    eff.value = '';
    check('the Plan row is a radio group named Plan effort, its stops Auto then Light to Max, each tip the profile\'s text',
      [plan().getAttribute('role'), plan().getAttribute('aria-label'), [...plan().children].map(b => [b.textContent, b.getAttribute('role'), b.title])],
      ['radiogroup', 'Plan effort', [['Auto', 'radio', "The session picks the planning depth from the change's risk"], ['Light', 'radio', 'A quick plan from one pass over the code'],
        ['Medium', 'radio', 'A plan with focused research'], ['High', 'radio', 'Parallel research across the repos and a self-critique of the plan'],
        ['Max', 'radio', 'High, plus an independent audit of the plan before you see it']]]);
    check('the Planner row is a radio group of Session, Fable and Codex, beside a slider named Planner effort',
      [$('.dn-planner', dialog()).getAttribute('aria-label'), plannerStops().map(b => b.textContent), range().type, range().getAttribute('aria-label')],
      ['Planner', ['Session', 'Fable', 'Codex'], 'range', 'Planner effort']);
    check('it opens on Auto and the session, the slider disabled at default', planState(), { plan: 'auto', planner: 'session', effort: off });
    const [auto, light] = [...plan().children].map(b => b.getBoundingClientRect());
    check('Plan\'s Auto is set apart from the levels, as Review\'s', light.left - auto.right >= 8, true);
    plannerStops()[2].click();
    check('Codex enables the slider: default, then its six efforts', planState().effort, { disabled: false, value: '0', max: '6', text: 'default', name: 'default' });
    check('the slider takes the keyboard', [range().tabIndex >= 0, getComputedStyle(range()).display !== 'none'], [true, true]);
    slide(6);
    check('its last stop is ultra, named beside it and in its aria-valuetext', planState().effort, { disabled: false, value: '6', max: '6', text: 'ultra', name: 'ultra' });
    plannerStops()[1].click();
    check('switching to Fable clamps ultra to its max', planState(), { plan: 'auto', planner: 'fable', effort: { disabled: false, value: '5', max: '5', text: 'max', name: 'max' } });
    slide(4);
    plannerStops()[2].click();
    check('an effort both take stays through a switch', planState().effort.text, 'xhigh');
    plannerStops()[0].click();
    check('the session disables the slider and takes it back to default', planState(), { plan: 'auto', planner: 'session', effort: off });
    plannerStops()[2].click();
    check('a planner picked again starts at default', planState().effort.text, 'default');
    close();
  }

  async function planRequests() {
    await open('PROJ-7');
    $('[data-plan="high"]', dialog()).click();
    $('[data-planner="codex"]', dialog()).click();
    slide(4);
    stops()[3].click();
    check('the hint\'s tip has the options\' lines, one block after the review effort\'s', $('.tk-hint [title]', dialog()).title,
      '/ticket:ticket PROJ-7\n\nReview effort: high\nPlan effort: high\nPlanner: codex at xhigh');
    POSTS.length = 0;
    $('.ok', dialog()).click();
    await until(() => posted('sessions/ticket').length);
    check('Start session sends the plan options to POST /api/sessions/ticket', posted('sessions/ticket').map(b => [b.ticket, b.review, b.plan, b.planner, b.plannerEffort]),
      [['PROJ-7', 'high', 'high', 'codex', 'xhigh']]);
    await until(() => !dialog());
    await open('PROJ-8');
    check('the dialog opens on the defaults again', planState(), { plan: 'auto', planner: 'session', effort: off });
    $('[data-planner="fable"]', dialog()).click();
    POSTS.length = 0;
    $('.ok', dialog()).click();
    await until(() => posted('sessions/ticket').length);
    check('a planner at default sends no effort, and Auto no plan effort', posted('sessions/ticket').map(b => [b.planner, 'plannerEffort' in b, 'plan' in b]), [['fable', false, false]]);
    await until(() => !dialog());
    await open('PROJ-8');
    POSTS.length = 0;
    $('.ok', dialog()).click();
    await until(() => posted('sessions/ticket').length);
    check('the defaults send none of them', posted('sessions/ticket').map(b => ['plan', 'planner', 'plannerEffort'].filter(f => f in b)), [[]]);
    await until(() => !dialog());

    await open('', { mode: 'local', title: 'Fix the copy', start: false });
    $('[data-plan="max"]', dialog()).click();
    $('[data-planner="fable"]', dialog()).click();
    slide(2);
    POSTS.length = 0;
    $('.ok', dialog()).click();
    await until(() => posted('sessions/local').length);
    check('Add to To Do sends them to POST /api/sessions/local', posted('sessions/local').map(b => [b.title, b.plan, b.planner, b.plannerEffort]), [['Fix the copy', 'max', 'fable', 'medium']]);
    await until(() => !dialog());

    await open();
    $('[data-planner="codex"]', dialog()).click();
    const before = asides();
    $('#modalBack').click();
    check('with a planner picked, a click beside the dialog closes it at once with an Undo', [asides() - before, !!dialog()], [1, false]);
  }

  async function planFill() {
    await open('PROJ-5', { mode: 'jira', plan: 'light', planner: 'codex', plannerEffort: 'ultra' });
    check('the Agent tab\'s fill picks the plan options', planState(), { plan: 'light', planner: 'codex', effort: { disabled: false, value: '6', max: '6', text: 'ultra', name: 'ultra' } });
    close();
    await open('PROJ-5', { mode: 'jira', plan: 'deep', planner: 'fable', plannerEffort: 'ultra' });
    check('unknown values leave the defaults: Auto, and default for an effort its planner lacks', [planState().plan, planState().planner, planState().effort.text], ['auto', 'fable', 'default']);
    close();
    CB.dash.start('PROJ-9');
    await until(() => $('.modal.dash-start'));
    const m = $('.modal.dash-start');
    check('Start Ticket Session has the rows, on the defaults', planState(m), { plan: 'auto', planner: 'session', effort: off });
    $('.dn-plan [data-plan="max"]', m).click();
    $('#modalBack').click();
    check('a plan effort picked there: a click beside takes it away with an Undo', m.isConnected, false);
    await undoAside();
    check('its Undo brings it back with the effort picked', [m.isConnected, planState(m).plan], [true, 'max']);
    $('.dn-planner [data-planner="fable"]', m).click();
    POSTS.length = 0;
    $('.ok', m).click();
    await until(() => posted('jira/start').length);
    check('its Start session sends them to POST /api/jira/start', posted('jira/start').map(b => [b.key, b.plan, b.planner, 'plannerEffort' in b]), [['PROJ-9', 'max', 'fable', false]]);
    await until(() => !$('.modal.dash-start'));
  }

  async function planFlows() {
    const start = async (key, opts, path) => {
      POSTS.length = 0;
      const r = await CB.dash.startSession(key, opts);
      return [r.ok, posted(path).map(b => [b.ticket || b.key, b.plan, b.planner, b.plannerEffort])];
    };
    const opts = { plan: 'max', planner: 'codex', plannerEffort: 'xhigh' };
    check('the Agent tab\'s starts send the plan options: a no-ticket item\'s', await start('nt-fix-the-copy', opts, 'sessions/local'), [true, [['nt-fix-the-copy', 'max', 'codex', 'xhigh']]]);
    check('a board ticket\'s', await start('PROJ-5', opts, 'sessions/ticket'), [true, [['PROJ-5', 'max', 'codex', 'xhigh']]]);
    check('an issue to do\'s', await start('PROJ-11', opts, 'jira/start'), [true, [['PROJ-11', 'max', 'codex', 'xhigh']]]);
    POSTS.length = 0;
    const r = await CB.dash.createItem({ title: 'Fix the copy', plan: 'light', planner: 'fable', start: false });
    check('a new item\'s', [r.ok, posted('sessions/local').map(b => [b.plan, b.planner, 'plannerEffort' in b])], [true, [['light', 'fable', false]]]);
    POSTS.length = 0;
    const bad = await CB.dash.createItem({ title: 'Fix the copy', planner: 'fable', plannerEffort: 'ultra' });
    check('and refuses an effort its planner lacks before it asks the server', [bad.ok, bad.text, POSTS.length], [false, 'A fable effort is one of low, medium, high, xhigh, max', 0]);
    POSTS.length = 0;
    await CB.dash.startSession('PROJ-6', { review: 'light', ...opts });
    await until(() => dialog());
    check('a start whose session died opens New ticket workspace with its plan options', planState(), { plan: 'max', planner: 'codex', effort: { disabled: false, value: '4', max: '6', text: 'xhigh', name: 'xhigh' } });
    close();
    await until(() => !dialog());
  }

  // ---- the start's choices past the efforts (FB01): repos, QA env, permissions, Start research only
  async function startOptions() {
    POSTS.length = 0;
    await open('PROJ-5');
    await until(() => dialog().querySelectorAll('.ns-repos .ns-chip').length === 2);
    const m = dialog();
    check('the repos show as chips', [...m.querySelectorAll('.ns-repos .ns-chip')].map(b => b.textContent), ['api', 'web']);
    check('Permissions offer Ask and Auto, Auto picked while Settings has no permission mode', [...m.querySelectorAll('.ns-perm .ns-chip')].map(b => [b.textContent, b.getAttribute('aria-pressed')]), [['Ask', 'false'], ['Auto', 'true']]);
    check('the QA env row says Test on, in plain words', [m.querySelector('.ns-qa-label').textContent, [...m.querySelectorAll('.ns-qa .ns-chip')].map(b => b.textContent).every(t => /^(Its own sandbox|The shared .+ \(queued\))$/.test(t))], ['Test on', true]);
    $('.ns-repos .ns-chip[data-v="api"]', m).click();
    const qa = $('.ns-qa .ns-chip', m);
    if (qa) qa.click();
    check('the consequence says what Start creates and that nothing is pushed', /^Start creates .*PROJ-5: 1 worktree.* Nothing is pushed\.$/.test($('.ns-consequence', m).textContent), true);
    check('Start and Research only', [...m.querySelectorAll('.row-btns .btn')].map(b => b.textContent), ['Cancel', 'Research only', 'Start']);
    $('.btn.research', m).click();
    await until(() => posted('sessions/ticket').length === 1);
    const body = posted('sessions/ticket')[0] || {};
    check('the start sends the repos and stop after research, and no permission mode: Auto shows as Settings\' (unset), which the server applies, so the session follows Settings', [body.repos, 'permissionMode' in body, body.stopAfter, qa ? !!body.qaEnv : true], ['api', false, 'research', true]);
    await until(() => !dialog());

    // Settings' ticket_defaults.permission_mode, once read, is what the row preselects, and the start
    // sends no mode (the server applies Settings'); a chip picked first stays picked and is sent, the
    // session's own for its life
    for (const [setting, pressed, sent, pick] of [['default', [['Ask', 'true'], ['Auto', 'false']], undefined, ''], ['auto', [['Ask', 'false'], ['Auto', 'true']], undefined, ''],
      ['plan', [['Ask', 'false'], ['Auto', 'false']], undefined, ''], ['default', [['Ask', 'false'], ['Auto', 'true']], 'auto', 'auto'], ['plan', [['Ask', 'true'], ['Auto', 'false']], 'default', 'default']]) {
      window.SETTINGS = { settings: [{ key: 'ticket_defaults', value: { permission_mode: setting }, source: 'file' }] };
      POSTS.length = 0;
      let held = null;
      const fetchWas = window.fetch;
      if (pick) window.fetch = async (url, o) => { if (String(url).includes('/api/settings')) await new Promise(r => { held = r; }); return fetchWas(url, o); };
      await open('PROJ-5');
      const d = dialog();
      if (pick) { await until(() => !!held); $(`.ns-perm .ns-chip[data-v="${pick}"]`, d).click(); held(); await sleep(50); }
      await until(() => JSON.stringify([...d.querySelectorAll('.ns-perm .ns-chip')].map(b => [b.textContent, b.getAttribute('aria-pressed')])) === JSON.stringify(pressed), 3000);
      const got = [...d.querySelectorAll('.ns-perm .ns-chip')].map(b => [b.textContent, b.getAttribute('aria-pressed')]);
      window.fetch = fetchWas;
      $('.btn.research', d).click();
      await until(() => posted('sessions/ticket').length === 1);
      check(`Settings has ${setting}${pick ? `, ${pick} picked before it was read` : ''}: the row shows it and the start sends ${sent || 'no mode'}`, [got, (posted('sessions/ticket')[0] || {}).permissionMode], [pressed, sent]);
      await until(() => !dialog());
    }
    window.SETTINGS = null;
  }

  // ---- many clones: the Repos row stays one line and one stop for Tab
  async function manyRepos() {
    const all = ['api', 'web', 'docs', 'infra', 'mobile', 'billing', 'search', 'mailer', 'gateway', 'worker'];
    window.REPOS = all;
    store.set('newSession.reposPicked', { worker: 2, mailer: 1 });
    await open('PROJ-5');
    await until(() => dialog().querySelectorAll('.ns-repos .ns-chip').length > 2);
    const m = dialog(), chips = () => [...m.querySelectorAll('.ns-repos .ns-chip')], names = () => chips().map(b => ('more' in b.dataset ? 'More' : b.dataset.v));
    check('ten clones: the six picked last or listed first, in the listed order, then More with the count of the rest', [names(), $('.ns-repos .ns-more', m).textContent], [['api', 'web', 'docs', 'infra', 'mailer', 'worker', 'More'], 'More… 4']);
    check('the row is one stop for Tab: its first chip', chips().map(b => b.tabIndex), [0, -1, -1, -1, -1, -1, -1]);
    chips()[0].focus();
    const arrow = k => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
    arrow('ArrowRight'); arrow('ArrowRight');
    check('→ moves along the row and takes the stop with it', [document.activeElement.dataset.v, chips().filter(b => b.tabIndex === 0).map(b => b.dataset.v)], ['docs', ['docs']]);
    arrow('End');
    check('End reaches More', 'more' in document.activeElement.dataset, true);
    arrow('Home');
    document.activeElement.click();
    check('a pick marks the chip and the label counts it', [chips()[0].getAttribute('aria-pressed'), chips()[0].textContent, m.querySelector('.ns-repos').previousElementSibling.querySelector('.dn-sub').textContent], ['true', 'api ✓', '1 picked']);
    $('.ns-repos .ns-more', m).click();
    check('More shows every clone, the pick kept, the focus on the first one it added', [names(), chips()[0].getAttribute('aria-pressed'), document.activeElement.dataset.v, chips().filter(b => b.tabIndex === 0).length], [all, 'true', 'mobile', 1]);
    check('an empty ticket field has no helper line repeating its placeholder', [$('.tk', m).value ? 'filled' : $('.tk-hint', m).textContent, /Jira link/.test($('.tk', m).placeholder)], [$('.tk', m).value ? 'filled' : '', true]);
    window.REPOS = null;
    close();
    await until(() => !dialog());
  }

  // ---- FB5: Start session… on a ticket whose workspace stands opens one dialog that continues it
  async function continueIt() {
    const text = el => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
    await open('PROJ-8');
    check('Start session… on a workspace that stands continues it: its title, its repos kept, no side switch, the keyboard on Start session',
      [text($('h2', dialog())), text(document.activeElement), $('.dn-mode', dialog()).classList.contains('hidden'), [...dialog().querySelectorAll('.ns-kept')].map(text),
        /^Start begins a new conversation in .*PROJ-8: its 2 worktrees and the plan stay\. Nothing is pushed\.$/.test(text($('.ns-consequence', dialog())))],
      ['Continue PROJ-8 from Review', 'Start session', true, ['api', 'web'], true]);
    await until(() => text($('.wm-sub', dialog())));
    check('its ticket stays as it is, its sub line says what stays, its repos the workspace\'s',
      [$('.tk', dialog()).readOnly, $('.tk', dialog()).value, text($('.wm-sub', dialog())), text($('.ns-repos', dialog()).previousElementSibling)],
      [true, 'PROJ-8', 'The workspace and the plan stay', 'Repos the workspace keeps its own']);
    const n = posted('sessions/ticket').length;
    document.activeElement.click(); // the button the keyboard is on: what Enter presses
    await until(() => posted('sessions/ticket').length > n);
    check('Start session starts PROJ-8', posted('sessions/ticket').slice(n).map(b => b.ticket), ['PROJ-8']);
    await until(() => !dialog());
    await open('PROJ-5');
    check('a ticket with no workspace opens New ticket workspace, its action Start', [text($('h2', dialog())), text($('.ok', dialog())), $('.tk', dialog()).readOnly], ['New ticket workspace', 'Start', false]);
    close();
    await until(() => !dialog());
  }

  // ---- FB6: Model is a switch like Effort: Default, the aliases, Other… with a field for a full name
  async function modelSwitch() {
    const text = el => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
    const g = () => $('.dn-model', dialog()), mstops = () => [...g().querySelectorAll('[role="radio"]')], other = () => $('.dn-other-in', dialog());
    const mpicked = () => text(mstops().find(b => b.getAttribute('aria-checked') === 'true'));
    const shows = el => !!el && !el.closest('.hidden') && el.getClientRects().length > 0;
    await open('PROJ-5');
    $('.dn-options', dialog()).open = true;
    check('Model is a switch like Effort: Default picked, the aliases, Other… last, no text field until Other',
      [g().getAttribute('role'), g().getAttribute('aria-label'), text(mstops()[0]), text(mstops().at(-1)), mstops().length === dashutil.MODELS.length + 2, mpicked(), shows(other())],
      ['radiogroup', 'Model', 'Default', 'Other…', true, 'Default', false]);
    check('no list of models to type from is left', dialog().querySelectorAll('datalist').length, 0);
    let n = posted('sessions/ticket').length;
    mstops()[1].click();
    check('an alias picked is the value, the Options line says it', [g().value, /Model fable/.test(text($('.dn-options .wm-disc-r', dialog())))], [dashutil.MODELS[0], true]);
    $('.ok', dialog()).click();
    await until(() => posted('sessions/ticket').length > n);
    check('a model picked is sent', posted('sessions/ticket').at(-1).model, dashutil.MODELS[0]);
    await until(() => !dialog());
    await open('PROJ-5');
    $('.dn-options', dialog()).open = true;
    mstops().at(-1).click();
    check('Other… takes a full name: its field shows, the keyboard in it', [shows(other()), document.activeElement === other(), mpicked()], [true, true, 'Other…']);
    other().value = 'my-model-1';
    other().dispatchEvent(new Event('input', { bubbles: true }));
    n = posted('sessions/ticket').length;
    $('.ok', dialog()).click();
    await until(() => posted('sessions/ticket').length > n);
    check('the name typed is sent', posted('sessions/ticket').at(-1).model, 'my-model-1');
    await until(() => !dialog());
    await open('PROJ-5', { model: 'my-model-1' });
    check('fill.model of a full name opens on Other… with it', [mpicked(), other().value, shows(other())], ['Other…', 'my-model-1', true]);
    mstops()[2].click();
    check('another stop hides the field and drops its text', [shows(other()), other().value, g().value], [false, '', dashutil.MODELS[1]]);
    mstops()[0].click();
    n = posted('sessions/ticket').length;
    $('.ok', dialog()).click();
    await until(() => posted('sessions/ticket').length > n);
    check('Default sends no model', 'model' in posted('sessions/ticket').at(-1), false);
    await until(() => !dialog());
    CB.dash.start('PROJ-11');
    await until(() => dialog());
    check('Start session has the same switch', [!!$('.dash-start .dn-model', document), $('.dash-start .dn-model').getAttribute('role'), $('.dash-start', document).querySelectorAll('datalist').length], [true, 'radiogroup', 0]);
    close();
    await until(() => !dialog());
  }

  const write = () => { document.getElementById('out').textContent = JSON.stringify({ ...OUT, passed: `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}` }, null, 1); };
  try {
    for (const phase of [board, row, keys, dirty, pressBeside, requests, fill, startDialog, flows, deadStart, planRows, planRequests, planFill, planFlows, ntDrop, startOptions, manyRepos, continueIt, modelSwitch]) {
      OUT.phase = phase.name;
      await phase();
      write();
    }
    delete OUT.phase;
  } catch (err) { OUT.error = String(err && err.stack || err); }
  check('the page threw no error', ERRORS, []);
  OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
  document.getElementById('out').textContent = JSON.stringify(OUT, null, 1);
})();
