'use strict';
// newsessioncases.js: the browser tests of the Review row, run in newsession.html (run.mjs). New Ticket
// Session opens with Auto picked on both sides, whatever was picked before, each stop's tip the
// profile's text; a click picks a stop, the arrow keys move along the stops without wrapping and Home
// and End go to the ends, the stop picked the one Tab reaches, its focus ring showing; a pick other
// than Auto makes a click beside the dialog ask in the confirmation dialog before it drops what was
// picked, Cancel keeping it and Discard dropping it; a press beside New Ticket Session or Start Ticket
// Session with something typed leaves the keyboard in the field typed in, which Cancel gives it back
// to, Esc reaching the dialog again; the session's request carries the level picked,
// Auto none, on the Jira ticket side (POST /api/sessions/ticket) and the No ticket side (POST
// /api/sessions/local); the hint's tip says the line the first message gets; the
// Agent tab's fill picks its stop; Start Ticket Session has the row too, a pick other than Auto making
// a click beside it ask, its level going to POST /api/jira/start; the starts the Agent tab's cards
// apply (CB.dash.startSession and createItem) send the level to each route, Auto none; and a start
// whose session died opens New Ticket Session filled in with its options, which Replace sends; a drop
// of a no-ticket item waiting in To Do on a working lane opens New Ticket Session for it on the No
// ticket side, its brief's title, criteria and guidance read-only and its options filled in, starting
// nothing, whose Start opens its workspace and terminal, leaving the
// board, and moves it to the lane it was dropped on. It
// writes {cases: [{label, ok, got, want}], error} into #out.
(async () => {
  const OUT = { cases: [] };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 8000) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) return false; await sleep(20); } return true; }
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });

  const dialog = () => $('.modal.dash-new');
  const group = () => $('.dn-review', dialog());
  const stops = () => [...group().querySelectorAll('[data-review]')];
  // picked is the stop checked, the stops Tab reaches and the one focused.
  const picked = () => ({ checked: stops().filter(b => b.getAttribute('aria-checked') === 'true').map(b => b.dataset.review),
    tabbable: stops().filter(b => b.tabIndex === 0).map(b => b.dataset.review), focused: document.activeElement && document.activeElement.dataset.review || '' });
  const key = name => group().dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }));
  const posted = path => POSTS.filter(p => p.path === path).map(p => p.body);
  // answer waits for the confirmation dialog (CB.confirm) and takes its action, or Cancel, answering
  // the question it showed.
  async function answer(yes) {
    await until(() => CB.confirm.showing());
    const q = CB.confirm.showing();
    $(yes ? '.cf-dialog .cf-ok' : '.cf-dialog .cf-cancel').click();
    await until(() => !CB.confirm.showing());
    return q;
  }
  const DISCARD = { title: 'Discard this ticket session?', text: 'What you typed is lost.', ok: 'Discard', cancel: 'Cancel', danger: true };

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
    check('the Review row is a radio group named Review effort, after Model and Effort', [g.getAttribute('role'), g.getAttribute('aria-label'),
      !!g.closest('.dn-field').previousElementSibling.matches('.dn-modelwarn'), g.closest('.dn-field').querySelector('label').textContent],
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
    check('the focus ring shows on the stop the keys reached', getComputedStyle(document.activeElement).outlineStyle, 'solid');
    stops()[2].click();
    check('a click picks a stop', picked(), { checked: ['medium'], tabbable: ['medium'], focused: 'medium' });
    close();
  }

  // ---- dirty: a pick other than Auto asks before a click beside the dialog drops it; Auto does not
  async function dirty() {
    await open();
    ASKED.length = 0;
    stops()[3].click();
    $('#modalBack').click();
    const told = await answer(false);
    check('with High picked, a click beside the dialog asks first, and stays when told no', [told, !!dialog(), picked().checked], [DISCARD, true, ['high']]);
    key('Home');
    $('#modalBack').click();
    check('back on Auto, a click beside it closes it at once', [ASKED.length, !!dialog()], [1, false]);
    await open();
    stops()[1].click();
    dialog().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    check('Esc with Light picked asks too, the dialog staying until it is answered', [await answer(true), ASKED.length], [DISCARD, 2]);
    await until(() => !dialog());
    check('Discard closes it', !!dialog(), false);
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
    await open('', { mode: 'jira' });
    const tk = $('.tk', dialog());
    tk.focus();
    document.execCommand('insertText', false, 'PROJ-12');
    press($('#modalBack'));
    check('typed in New Ticket Session, a press beside it asks first; Cancel gives the keyboard back to the field',
      [await answer(false), !!dialog(), document.activeElement === tk], [DISCARD, true, true]);
    esc();
    const again = await until(() => CB.confirm.showing(), 2000);
    check('Esc then reaches the dialog, which asks again', again, true);
    if (again) await answer(true); else close();
    await until(() => !dialog());
    CB.dash.start('PROJ-9');
    await until(() => $('.modal.dash-start'));
    const m = $('.modal.dash-start'), extra = $('.extra', m);
    extra.focus();
    document.execCommand('insertText', false, 'Only the copy.');
    press($('#modalBack'));
    check('typed in Start Ticket Session, a press beside it asks first; Cancel gives the keyboard back to the field',
      [await answer(false), m.isConnected, document.activeElement === extra], [DISCARD, true, true]);
    esc();
    check('Esc then reaches the dialog, which closes', m.isConnected, false);
    if (m.isConnected) $('.btn.cancel', m).click();
  }

  // ---- the requests: the level picked goes with the session's start, Auto none, on each side
  async function requests() {
    await open('PROJ-7');
    stops()[1].click();
    check('the hint\'s tip is the first message, the review effort\'s line in it', $('.tk-hint code', dialog()).title, '/ticket PROJ-7\n\nReview effort: light');
    POSTS.length = 0;
    $('.ok', dialog()).click();
    await until(() => posted('sessions/ticket').length);
    check('Start Session sends the level picked to POST /api/sessions/ticket', posted('sessions/ticket').map(b => [b.ticket, b.review]), [['PROJ-7', 'light']]);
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
    check('the No ticket side\'s tip says the level too', [...dialog().querySelectorAll('.nt-hint code[title]')].at(-1).title, '/ticket nt-fix-the-copy\n\nReview effort: medium');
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
    check('on Auto with nothing typed, a click beside it closes it at once', [ASKED.length, !!$('.modal.dash-start')], [0, false]);
    CB.dash.start('PROJ-9');
    await until(() => $('.modal.dash-start'));
    m = $('.modal.dash-start');
    $('.dn-review [data-review="high"]', m).click();
    $('#modalBack').click();
    check('with High picked, a click beside it asks first, and stays when told no', [await answer(false), !!$('.modal.dash-start')], [DISCARD, true]);
    POSTS.length = 0;
    $('.ok', m).click();
    await until(() => posted('jira/start').length);
    check('its Start Session sends the level to POST /api/jira/start', posted('jira/start').map(b => [b.key, b.review]), [['PROJ-9', 'high']]);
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
    check('a start whose session died opens New Ticket Session for its key', [r.ok, $('.tk', dialog()).value], [false, 'PROJ-6']);
    check('filled in with the start\'s model, effort, review effort and extra instructions',
      [$('.model', dialog()).value, $('.effort', dialog()).value, picked().checked, $('.extra', dialog()).value], ['opus', 'high', ['light'], 'Only the copy.']);
    $('.ok', dialog()).click();
    await until(() => $('.ok', dialog()).textContent === 'Replace Session' && !$('.ok', dialog()).disabled);
    $('.ok', dialog()).click();
    await until(() => posted('sessions/ticket').length === 3);
    const sent = ['PROJ-6', 'opus', 'high', 'light', 'Only the copy.'];
    check('its Start, then Replace, start it again with them', posted('sessions/ticket').map(b => [b.ticket, b.model, b.effort, b.review, b.extra, !!b.replace]),
      [[...sent, false], [...sent, false], [...sent, true]]);
    await until(() => !dialog());
  }

  // ---- a no-ticket item dropped on a working lane opens New Ticket Session, its brief's options filled in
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
    await until(() => dialog() && $('.model', dialog()).value);
    check('the drop opens New Ticket Session for the item and starts nothing', [!!dialog(), $('.tk', dialog()).value, POSTS.length], [true, 'nt-tidy-docs', 0]);
    check('on the No ticket side', $('[data-mode="local"]', dialog()).getAttribute('aria-checked'), 'true');
    check('showing its brief\'s title, criteria and guidance, read-only, and no Start a session now',
      [...['.nt-title', '.nt-acs', '.nt-guide'].map(s => [$(s, dialog()).value, $(s, dialog()).readOnly]), !!$('.nt-start', dialog()).getClientRects().length],
      [['Tidy the docs', true], ['no dead links\none style', true], ['Start with the README.', true], false]);
    check('its Start button reads Start Session', $('.ok', dialog()).textContent, 'Start Session');
    check('filled in with its brief\'s model, effort and review effort', [$('.model', dialog()).value, $('.effort', dialog()).value, picked().checked], ['sonnet', 'high', ['light']]);
    const asked = ASKED.length;
    $('#modalBack').click();
    check('the brief\'s options are no typing: a click beside it closes it at once', [ASKED.length - asked, !!dialog()], [0, false]);
    to.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt })); // no drag: nothing
    card.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
    await sleep(30);
    to.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
    await until(() => dialog() && $('.model', dialog()).value);
    $('.ok', dialog()).click();
    await until(() => posted('tickets/status').length);
    check('its Start starts the session with them', posted('sessions/ticket').map(b => [b.ticket, b.model, b.effort, b.review]), [['nt-tidy-docs', 'sonnet', 'high', 'light']]);
    check('and opens its workspace and terminal, leaving the board', [opened, shown], [[['nt-tidy-docs', '/ws/nt-tidy-docs']], [['nt-tidy-docs-1', false]]]);
    check('then moves it to the lane it was dropped on', posted('tickets/status').map(b => [b.key, b.status]), [['nt-tidy-docs', 'implementing']]);
    delete CB.term;
    delete CB.ws;
  }

  const write = () => { document.getElementById('out').textContent = JSON.stringify({ ...OUT, passed: `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}` }, null, 1); };
  try {
    for (const phase of [board, row, keys, dirty, pressBeside, requests, fill, startDialog, flows, deadStart, ntDrop]) {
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
