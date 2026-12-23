'use strict';
// confirmcases.js: the browser tests of the confirmation dialog (web/confirm.js), run in confirm.html
// (run.mjs): what it shows and how (a .modal on a backdrop of its own, the keys its own, role
// alertdialog labelled by its title and described by its text, its words text and never HTML, the
// text's line breaks kept, Cancel first and the action last, named for it, danger or primary); the
// keyboard at open (Cancel for a destructive action, else the action), Tab and Shift+Tab going round
// its buttons, the keyboard taken back should anything take it, Enter on the focused button, Esc, a
// click outside but not a double-click's second click, a key held down since before it showed; no key
// reaching the page while it shows, a chord neither, and the keyboard back where it was once it
// closed; a press on #modalBack beside another dialog leaving the keyboard in it; over another dialog,
// above it on a backdrop of its own, that dialog and its backdrop left as they were and its keyboard
// given back, and its backdrop taken along once that dialog went meanwhile; and one at a time, a
// second question waiting its turn and one asked again while it shows joining it. It writes {cases:
// [{label, ok, got, want}], error} into #out.
(async () => {
  const OUT = { cases: [] };
  const $ = (s, el = document) => el.querySelector(s);
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 4000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(10); } return true; }
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });

  const dialogs = () => [...document.querySelectorAll('.cf-dialog')];
  const dialog = () => $('.cf-dialog');
  // key presses a key on what has the keyboard, as a key typed does
  const key = (k, o = {}) => (document.activeElement || document.body).dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...o }));
  // focused names what has the keyboard: a button of the dialog by its words, else an element's id
  const focused = () => { const a = document.activeElement; return !a ? '' : a.closest('.cf-dialog') ? a.textContent : a.id || a.tagName; };
  const z = el => Number(getComputedStyle(el).zIndex);

  // ---- what it shows, the keyboard at open, Tab, the keys it keeps, Enter on Cancel
  async function shows() {
    $('#opener').focus();
    const asked = CB.confirm({ title: 'Delete the chat “<b>Plans</b>”?', text: 'Its messages go for good.\nIts answer stops.', ok: 'Delete', danger: true });
    const m = dialog(), text = $('.cf-text', m);
    check('a .modal on a backdrop of its own, the keys its own', [dialogs().length, m.classList.contains('modal'), !!$('.modal-back.cf-back'), m.hasAttribute('data-own-keys')],
      [1, true, true, true]);
    check('role alertdialog, modal, labelled by its title and described by its text', [m.getAttribute('role'), m.getAttribute('aria-modal'),
      document.getElementById(m.getAttribute('aria-labelledby')).textContent, document.getElementById(m.getAttribute('aria-describedby')).textContent],
    ['alertdialog', 'true', 'Delete the chat “<b>Plans</b>”?', 'Its messages go for good.\nIts answer stops.']);
    check('its words are text, never HTML', m.querySelectorAll('b').length, 0);
    check('the text keeps its line breaks', [getComputedStyle(text).whiteSpace, text.offsetHeight > 1.5 * parseFloat(getComputedStyle(text).lineHeight)], ['pre-line', true]);
    check('Cancel first and the action last, named for it, in the danger style', [...m.querySelectorAll('.row-btns button')].map(b => [b.textContent, b.className]),
      [['Cancel', 'btn cancel cf-cancel'], ['Delete', 'btn ok cf-ok danger']]);
    // paint reads a computed colour as rgb()/rgba(): a mixed token computes to color(srgb …)
    const paint = s => s.replace(/color\(srgb ([\d.]+) ([\d.]+) ([\d.]+)(?: \/ ([\d.]+))?\)/g, (m, r, g, b, a) => { const c = [r, g, b].map(v => Math.round(v * 255)).join(', '); return a === undefined ? `rgb(${c})` : `rgba(${c}, ${+a})`; });
    check('a destructive action starts the keyboard on Cancel, its white ring showing', [focused(), /rgba\(255, 255, 255, 0\.45\)/.test(paint(getComputedStyle(document.activeElement).boxShadow))], ['Cancel', true]);
    check('it has the one anatomy, S wide and centred: a red-tinted icon tile, ✕, ghost Cancel with esc and the one red-tinted action with ⌘↵', wmAnatomy(m),
      { tile: true, title: true, x: true, red: true, buttons: [['Cancel', 'cancel', 'Esc'], ['Delete', 'danger', '⌘↵']], coloured: 1, width: 380, inside: true, centred: true });
    check('the destructive action is a red outline with no fill (docs/frontend.md › Colour), and the tile shows the icon of its verb', [paint(getComputedStyle($('.cf-ok', m)).backgroundColor), /rgba\(239, 83, 80, 0\.42\)/.test(paint(getComputedStyle($('.cf-ok', m)).boxShadow)), $('.wm-tile svg', m).dataset.ic],
      ['rgba(0, 0, 0, 0)', true, 'trash']);
    check('showing() is the question shown', CB.confirm.showing(),
      { title: 'Delete the chat “<b>Plans</b>”?', text: 'Its messages go for good.\nIts answer stops.', ok: 'Delete', cancel: 'Cancel', danger: true });
    const seen = [];
    for (const shiftKey of [false, false, true, true]) { key('Tab', { shiftKey }); seen.push(focused()); }
    check('Tab and Shift+Tab go round its buttons, never out', seen, ['Delete', 'Cancel', 'Delete', 'Cancel']);
    $('#field').focus();
    check('the keyboard taken elsewhere comes back to its button', focused(), 'Cancel');
    REACHED.length = 0;
    CHORDS.length = 0;
    key('x');
    key('w', { altKey: true, code: 'KeyW' });
    key('ArrowDown');
    check('no key reaches the page while it shows, a chord neither', [REACHED, CHORDS], [[], []]);
    key('Enter');
    check('Enter takes the focused button: Cancel answers false', await asked, false);
    check('it closes, its backdrop too, and the keyboard goes back where it was', [dialogs().length, !!$('.cf-back'), focused(), CB.confirm.showing()], [0, false, 'opener', null]);
    REACHED.length = 0;
    key('x');
    check('keys reach the page again once it closed', REACHED, ['x', 'document x']);
  }

  // ---- the action's answer, Esc, a click outside, a key held down
  async function answers() {
    $('#opener').focus();
    let asked = CB.confirm({ title: 'Mark acme/api#189 ready for review?', text: 'Its reviewers will be notified.', ok: 'Ready for review' });
    check('any other action starts the keyboard on itself, in the primary style', [focused(), $('.cf-ok').classList.contains('primary')], ['Ready for review', true]);
    key('Enter');
    check('Enter on the action answers true', await asked, true);
    asked = CB.confirm({ title: 'Kill the terminal session “api”?', ok: 'Kill', danger: true });
    check('a question with no text has no description', [!!$('.cf-text', dialog()), dialog().hasAttribute('aria-describedby')], [false, false]);
    key('Escape');
    check('Esc answers false', await asked, false);
    asked = CB.confirm({ title: 'Archive PROJ-123?', text: 'Its ledger entry moves to the archive and the card leaves the board.', ok: 'Archive', danger: true });
    $('.cf-back').dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 2 }));
    await sleep(20);
    check("a double-click's second click outside, the first having opened it, leaves it up", !!dialog(), true);
    $('.cf-back').click();
    check('a click outside answers false', await asked, false);
    asked = CB.confirm({ title: 'Discard this comment?', ok: 'Discard', danger: true });
    $('.cf-ok').click();
    check('a click on the action answers true', await asked, true);
    asked = CB.confirm({ title: 'Discard this comment?', ok: 'Discard', danger: true });
    key('Enter', { repeat: true });
    await sleep(20);
    check('Enter held down since before it showed answers nothing', [!!dialog(), focused()], [true, 'Cancel']);
    $('.cf-cancel').click();
    check('Cancel answers false', await asked, false);
  }

  // ---- over another dialog: above it on a backdrop of its own, that dialog and its backdrop left as
  // they were, its keyboard given back
  async function stacked() {
    const below = document.createElement('div');
    below.className = 'modal';
    below.id = 'below';
    below.setAttribute('data-own-keys', '');
    below.innerHTML = '<div class="form"><h2>New ticket workspace</h2><input class="tk" aria-label="Ticket"><div class="row-btns"><button class="btn cancel">Cancel</button><button class="btn primary ok">Start session</button></div></div>';
    document.body.appendChild(below);
    const back = $('#modalBack'), onBack = () => {};
    back.classList.remove('hidden');
    back.onclick = onBack;
    const tk = $('.tk', below);
    tk.value = 'PROJ-123';
    tk.focus();
    tk.setSelectionRange(3, 3);
    const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true, detail: 1 });
    back.dispatchEvent(press);
    check('a press on #modalBack beside the dialog leaves the keyboard in it, the press\'s default prevented', [press.defaultPrevented, document.activeElement === tk], [true, true]);
    const asked = CB.confirm({ title: 'Discard this ticket session?', text: 'What you typed is lost.', ok: 'Discard', danger: true });
    const m = dialog(), cover = $('.cf-back'), r = below.getBoundingClientRect(), c = m.getBoundingClientRect();
    check('over a dialog it shows above it, on a backdrop of its own above that dialog',
      [z(m) > z(below), z(cover) > z(below), document.elementFromPoint(r.left + 4, r.bottom - 4) === cover, m.contains(document.elementFromPoint(c.left + c.width / 2, c.top + 20))],
      [true, true, true, true]);
    check('the dialog below and its backdrop stay as they were', [below.isConnected, back.classList.contains('hidden'), back.onclick === onBack, tk.value], [true, false, true, 'PROJ-123']);
    $('.cf-cancel').click();
    check('Cancel answers false', await asked, false);
    check('the dialog below gets the keyboard back where it was, its backdrop still up', [document.activeElement === tk, tk.selectionStart, back.classList.contains('hidden'), back.onclick === onBack, !!$('.cf-back')],
      [true, 3, false, true, false]);
    const again = CB.confirm({ title: 'Discard this ticket session?', text: 'What you typed is lost.', ok: 'Discard', danger: true });
    below.remove(); // closed meanwhile, as a dialog does seeing another .modal: its backdrop left up
    $('.cf-ok').click();
    check('a dialog below that went meanwhile: its backdrop goes with the question', [await again, back.classList.contains('hidden'), back.onclick], [true, true, null]);
  }

  // ---- one at a time: a second question waits its turn, one asked again while it shows joins it
  async function queue() {
    $('#opener').focus();
    const got = [];
    const api = CB.confirm({ title: 'Kill the terminal session “api”?', ok: 'Kill', danger: true }).then(v => got.push(['api', v]));
    const web = CB.confirm({ title: 'Kill the terminal session “web”?', ok: 'Kill', danger: true }).then(v => got.push(['web', v]));
    const again = CB.confirm({ title: 'Kill the terminal session “api”?', ok: 'Kill', danger: true }).then(v => got.push(['api again', v]));
    check('one at a time: the first shows, the second waits its turn, the first asked again joins it', [dialogs().length, $('.cf-title').textContent],
      [1, 'Kill the terminal session “api”?']);
    $('.cf-ok').click();
    await Promise.all([api, again]);
    check('the first and the same question asked again get one answer', got, [['api', true], ['api again', true]]);
    await until(() => dialogs().length && $('.cf-title').textContent.includes('web'));
    check('the second shows once the first was answered, the keyboard on its Cancel', [dialogs().length, $('.cf-title').textContent, focused()],
      [1, 'Kill the terminal session “web”?', 'Cancel']);
    key('Escape');
    await web;
    check('then it answers, and the keyboard goes back where it was', [got, focused(), dialogs().length], [[['api', true], ['api again', true], ['web', false]], 'opener', 0]);
  }

  // ---- the one modal system: the context line, the icon by the verb, ⌘↵, ✕, the orange action, the trap
  async function system() {
    $('#opener').focus();
    let asked = CB.confirm({ title: 'Stop the agent?', context: 'PROJ-12 · Implement, working for 4 min', text: 'It stops mid-step. What it wrote stays in the worktree.', ok: 'Stop now', danger: true });
    let m = dialog();
    check('its header says what it acts on in one context line, the tile showing the icon of the action\'s verb', [$('.wm-sub', m).textContent, $('.wm-tile svg', m).dataset.ic, $('.wm-hd h2', m).textContent],
      ['PROJ-12 · Implement, working for 4 min', 'stop', 'Stop the agent?']);
    key('Enter', { metaKey: true });
    check('⌘↵ takes the action from anywhere in it, Cancel focused too', await asked, true);
    asked = CB.confirm({ title: 'Reopen this comment?', text: 'It opens again and goes with the next round.', ok: 'Reopen' });
    m = dialog();
    check('a question that destroys nothing has a neutral tile and the one orange action, its key inside', [wmAnatomy(m), getComputedStyle($('.cf-ok', m)).backgroundColor],
      [{ tile: true, title: true, x: true, red: false, buttons: [['Cancel', 'cancel', 'Esc'], ['Reopen', 'action', '⌘↵']], coloured: 1, width: 380, inside: true, centred: true }, 'rgb(255, 152, 0)']);
    const seen = [];
    for (let i = 0; i < 5; i++) { key('Tab'); seen.push(m.contains(document.activeElement)); }
    check('Tab never leaves it', seen, [true, true, true, true, true]);
    $('.wm-x', m).click();
    check('✕ cancels, as Esc does', [await asked, dialogs().length, focused()], [false, 0, 'opener']);
    asked = CB.confirm({ title: 'Reopen this comment?', ok: 'Reopen' });
    key('Escape');
    check('Esc cancels', await asked, false);
  }

  // polish1 M1: the question's own backdrop fades in under it over --motion-fast and goes as a copy
  // fading where it was, as a dialog's scrim does (modal.js); under reduced motion it comes and goes at once
  async function eases() {
    const runs = el => (el ? el.getAnimations().map(a => Math.round(a.effect.getTiming().duration)) : null);
    const copies = () => [...document.querySelectorAll('.cf-back.mo-copy')];
    try {
      CB.motion.reduced(false);
      const fast = CB.motion.speed('fast');
      let asked = CB.confirm({ title: 'Reopen this comment?', ok: 'Reopen' });
      const inBack = runs($('.cf-back')), inDialog = runs(dialog());
      key('Escape');
      await asked;
      const copy = copies()[0], outBack = runs(copy);
      check('polish1 M1: the backdrop fades in with the dialog, over --motion-fast', [inBack.length > 0 && inBack.every(d => d === fast), inDialog.length > 0], [true, true]);
      check('polish1 M1: …and goes as a copy fading over --motion-fast, the live backdrop gone at once',
        [!!copy, outBack && outBack.length > 0 && outBack.every(d => d === fast), document.querySelectorAll('.cf-back:not(.mo-copy)').length, copy && copy.inert], [true, true, 0, true]);
      for (const a of document.getAnimations()) a.finish();
      await until(() => !copies().length, 2000, 'the copy goes once its fade ends');
      CB.motion.reduced(true);
      asked = CB.confirm({ title: 'Reopen this comment?', ok: 'Reopen' });
      const still = runs($('.cf-back'));
      key('Escape');
      await asked;
      check('polish1 M1: under reduced motion the backdrop comes and goes at once', [still, copies().length], [[], 0]);
    } finally { CB.motion.reduced(null); }
  }

  const write = () => { document.getElementById('out').textContent = JSON.stringify({ ...OUT, passed: `${OUT.cases.filter(x => x.ok).length} of ${OUT.cases.length}` }, null, 1); };
  try {
    for (const phase of [shows, answers, stacked, queue, system, eases]) {
      OUT.phase = phase.name;
      await phase();
      write();
    }
    delete OUT.phase;
  } catch (err) { OUT.error = String(err && err.stack || err); }
  check('the page threw no error', ERRORS, []);
  OUT.passed = `${OUT.cases.filter(x => x.ok).length} of ${OUT.cases.length}`;
  document.getElementById('out').textContent = JSON.stringify(OUT, null, 1);
})();
