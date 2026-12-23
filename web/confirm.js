'use strict';
// confirm.js: the page's one confirmation dialog, which every question before an action asks in place
// of the browser's confirm() (the page calls none of confirm, alert and prompt: test/confirm.test.js
// holds it to that). CB.confirm({title, text, ok, cancel, danger}) asks title, with text under it as
// plain text, its line breaks kept, and resolves to true once ok is taken (the action's name: Discard,
// Delete, Kill…; OK by default), false on cancel (Cancel by default), Esc or a click outside.
// It is a dialog of the one modal system (CB.modal, size S: the icon tile, icon by the action's verb
// unless given, the title, context as the header's one line, ✕; ghost Cancel first and the action last,
// red-tinted .btn.danger for a destructive action, else .btn.primary; ⌘↵ takes the action), role
// alertdialog, labelled by its title and described by its text. The keyboard starts on Cancel for a destructive action, else on the
// action; Tab and Shift+Tab stay on its buttons, Enter takes the focused one, and once it closes the
// keyboard goes back where it was. It shows over everything, another dialog too, on a backdrop of its
// own (.cf-back), which fades in and out with the dialog (CB.motion, as modal.js eases its scrim) and
// leaves the dialog under it and that dialog's backdrop as they are; a press on
// that dialog's backdrop (#modalBack) leaves the keyboard in that dialog, so that a question its click
// asks gives it back to the field it was in. While it shows the keys are its own (data-own-keys), and
// none reaches the page, chords included, as none does under the browser's confirm(): its listener on
// the window, added as this script loads, runs before app.js's and the others'. One shows at a time:
// a question asked meanwhile waits its turn, and one asked again while it shows or waits (the same
// title, context, text and buttons) joins it, one answer for both. CB.confirm.showing() is the question shown,
// {title, text, ok, cancel, danger}, else null. With alt (a second, destructive way on: Discard beside
// Save) a third button sits between Cancel and the action, and the promise resolves to 'alt' for it.
(() => {
  let seq = 0;
  let shown = null;    // the question shown: its words, promise and resolve, el, back, buttons, opener
  const waiting = [];  // the questions after it, in turn
  let refocusing = false;

  const wordsOf = q => ({ title: q.title, text: q.text, ok: q.ok, cancel: q.cancel, danger: q.danger, ...(q.alt ? { alt: q.alt } : {}) });
  const mu = modalutil;
  const sameAs = (a, b) => JSON.stringify([wordsOf(a), a.context]) === JSON.stringify([wordsOf(b), b.context]);

  // start 'cancel' starts the keyboard on Cancel for an action that is not destructive but cannot be
  // taken back (a merge on GitHub), so a stray Enter does nothing
  function ask({ title = '', text = '', ok = 'OK', cancel = 'Cancel', danger = false, icon = '', context = '', alt = '', start = '' } = {}) {
    const q = { title: String(title), text: String(text || ''), ok: String(ok || 'OK'), cancel: String(cancel || 'Cancel'), danger: !!danger, alt: String(alt || ''), start: start === 'cancel' ? 'cancel' : '' };
    q.icon = String(icon || mu.iconFor(q.ok, q.danger));
    q.context = String(context || '');
    const same = [shown, ...waiting].find(x => x && sameAs(x, q));
    if (same) return same.promise;
    q.promise = new Promise(resolve => { q.resolve = resolve; });
    waiting.push(q);
    show();
    return q.promise;
  }

  // show shows the next question waiting, unless one shows.
  function show() {
    if (shown || !waiting.length) return;
    const q = shown = waiting.shift(), n = ++seq;
    q.opener = document.activeElement;
    q.back = document.createElement('div');
    q.back.className = 'modal-back cf-back';
    const m = q.el = document.createElement('div');
    m.className = 'modal cf-dialog';
    m.tabIndex = -1;
    m.setAttribute('role', 'alertdialog');
    m.setAttribute('aria-modal', 'true');
    m.setAttribute('aria-labelledby', 'cfTitle' + n);
    m.setAttribute('data-own-keys', '');
    m.innerHTML = '<div class="form"><h2 class="cf-title"></h2><p class="cf-text wm-ct"></p>' +
      '<div class="row-btns"><button type="button" class="btn cancel cf-cancel"></button><button type="button" class="btn ok cf-ok"></button></div></div>';
    const [title, text, no, yes] = ['.cf-title', '.cf-text', '.cf-cancel', '.cf-ok'].map(s => m.querySelector(s));
    title.id = 'cfTitle' + n;
    title.textContent = q.title;
    if (q.text) {
      text.id = 'cfText' + n;
      text.textContent = q.text;
      m.setAttribute('aria-describedby', text.id);
    } else text.remove();
    no.textContent = q.cancel;
    yes.textContent = q.ok;
    yes.classList.add(q.danger ? 'danger' : 'primary');
    q.buttons = [no, yes];
    q.yes = yes;
    // alt is a second, destructive way on (Discard beside Save): it sits between Cancel and the action and answers 'alt'
    if (q.alt) {
      const other = q.altEl = document.createElement('button');
      other.type = 'button';
      other.className = 'btn danger cf-alt';
      other.textContent = q.alt;
      other.addEventListener('click', () => answer(q, 'alt'));
      yes.before(other);
      q.buttons = [no, other, yes];
    }
    no.addEventListener('click', () => answer(q, false));
    yes.addEventListener('click', () => answer(q, true));
    // a press outside cancels, the keyboard staying where it is meanwhile
    q.back.addEventListener('mousedown', e => e.preventDefault());
    q.back.addEventListener('click', e => { if (e.detail < 2) answer(q, false); }); // not a double-click's second click, which opened it
    document.body.append(q.back, m);
    if (window.CB.motion) window.CB.motion.enter(q.back, { grow: false, dy: 0 });
    window.CB.modal.adopt(m, { size: 's', icon: q.icon, danger: q.danger, sub: q.context, action: '.cf-ok', cancel: '.cf-cancel', close: () => answer(q, false) });
    document.addEventListener('focusin', keepIn, true);
    focus(q.danger || q.start === 'cancel' ? no : yes);
  }

  // focus gives button b the keyboard, keepIn leaving that move alone.
  function focus(b) {
    refocusing = true;
    try { b.focus({ preventScroll: true }); } finally { refocusing = false; }
  }

  // keepIn brings the keyboard back to the question's button it left, should anything take it.
  function keepIn(e) {
    const q = shown;
    if (!q || refocusing || q.el.contains(e.target)) return;
    focus(q.last || (q.danger || q.start === 'cancel' ? q.buttons[0] : q.yes));
  }

  // answer closes the question with yes, gives the keyboard back to what had it and resolves its
  // promise; the next question shows once what waited for the answer ran. A dialog under it that went
  // meanwhile left #modalBack up for this one, which takes it along.
  function answer(q, yes) {
    if (shown !== q) return;
    shown = null;
    document.removeEventListener('focusin', keepIn, true);
    q.el.remove();
    if (window.CB.motion) window.CB.motion.dismiss(q.back, { dy: 0 });
    q.back.remove();
    const back = document.getElementById('modalBack');
    if (back && !document.querySelector('.modal') && !back.classList.contains('hidden')) { back.classList.add('hidden'); back.onclick = null; }
    const o = q.opener;
    if (o && o !== document.body && o.isConnected && typeof o.focus === 'function') o.focus({ preventScroll: true });
    q.resolve(yes);
    if (waiting.length) setTimeout(show);
  }

  // onKey takes every key while a question shows: Esc cancels, Tab and Shift+Tab go round its
  // buttons and Enter takes the focused one (Space does, as a button's own key); none goes further.
  function onKey(e) {
    const q = shown;
    if (!q) return;
    e.stopImmediatePropagation();
    if (e.type !== 'keydown' || e.isComposing) return;
    const at = q.buttons.indexOf(document.activeElement);
    if (at >= 0) q.last = q.buttons[at];
    if (e.key === 'Escape') { e.preventDefault(); answer(q, false); }
    else if (mu.keyOf(e) === 'action') { e.preventDefault(); answer(q, true); }
    else if (e.key === 'Tab') {
      e.preventDefault();
      const n = q.buttons.length;
      focus(q.buttons[at < 0 ? 0 : (at + (e.shiftKey ? n - 1 : 1)) % n]);
      q.last = document.activeElement;
    } else if (e.key === 'Enter' && at >= 0) {
      e.preventDefault();
      if (!e.repeat) answer(q, q.buttons[at] === q.yes ? true : q.buttons[at] === q.altEl ? 'alt' : false); // a key held down since before it showed answers nothing
    }
  }
  for (const type of ['keydown', 'keypress', 'keyup']) addEventListener(type, onKey, true);
  // A press on #modalBack, the backdrop of the app's other dialogs, leaves the keyboard in the dialog
  // beside it, as a press on .cf-back does: a question its click asks (a dismiss of what was typed)
  // gives the keyboard back to the field it was in.
  addEventListener('mousedown', e => { if (e.target.id === 'modalBack') e.preventDefault(); }, true);

  ask.showing = () => (shown ? wordsOf(shown) : null);
  window.CB.confirm = ask;
})();
