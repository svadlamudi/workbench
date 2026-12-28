'use strict';
// modalutil.js: the rules of the one modal system (modal.js, modal.css) that need no page: the five
// widths and when a list dialog steps up to XL in two columns, what a key means in a dialog, the footer rule (ghost Cancel, at most one secondary, one
// action at the far right, at most one coloured), the keys shown inside the buttons, the icon a
// question gets from the word on its action, the one-line context and where Tab goes next.

const modalutil = (() => {
  const SIZES = { s: 380, m: 480, l: 640, xl: 880, xxl: 1040 };
  const sizeOf = name => (Object.prototype.hasOwnProperty.call(SIZES, name) ? name : 'm');
  const widthOf = name => SIZES[sizeOf(name)];

  // A list of like rows splits into two columns, its dialog at XL, past SPLIT rows; a list of blocks
  // (a repo's card each) from BLOCKS. A list read in order (order: merge order, steps, progress rows)
  // never splits.
  const SPLIT = 6, BLOCKS = 4;
  const splits = (n, { block = false, order = false } = {}) => !order && (block ? n >= BLOCKS : n > SPLIT);

  // fitOf is the width a dialog at tier at takes for its list of n rows: XL when the list splits and
  // it is narrower, else
  // the one it has. It never steps back down while open.
  const fitOf = (at, n, opts) => (splits(n, opts) && widthOf(at) < SIZES.xl ? 'xl' : sizeOf(at));

  // linesOf is how many lines n rows take in two columns: the first column takes the extra row.
  const linesOf = n => Math.ceil(n / 2);

  // across is the row an arrow key goes to from the at-th of n rows in two columns, -1 for none: ← and
  // → the one on the same line of the other column, ↑ and ↓ the one before or after in reading order
  // (down the first column, then on into the second).
  function across(at, n, key) {
    const lines = linesOf(n), first = at < lines;
    const to = { ArrowLeft: first ? -1 : at - lines, ArrowRight: first ? at + lines : -1, ArrowUp: at - 1, ArrowDown: at + 1 }[key];
    return to === undefined || to < 0 || to >= n ? -1 : to;
  }

  // keyOf is what a keydown means in a dialog: 'cancel' (Esc), 'action' (⌘↵ or Ctrl+↵), 'secondary'
  // (⇧⌘↵), 'next' and 'prev' (Tab, Shift+Tab), else ''. A key held down, or one that composes text,
  // means nothing.
  function keyOf(e) {
    if (!e || e.isComposing) return '';
    const mod = !!(e.metaKey || e.ctrlKey);
    if (e.key === 'Escape') return mod || e.altKey ? '' : 'cancel';
    if (e.key === 'Tab') return mod || e.altKey ? '' : e.shiftKey ? 'prev' : 'next';
    if (e.key === 'Enter' && mod && !e.altKey && !e.repeat) return e.shiftKey ? 'secondary' : 'action';
    return '';
  }

  const KEYS = { cancel: 'Esc', action: '⌘↵', secondary: '⇧⌘↵' };
  // keyLabel is the chip a footer button of role shows; a dialog that applies at once closes with
  // Done, which takes Esc in Cancel's place.
  const keyLabel = role => KEYS[role] || '';

  // footerPlan orders a footer's buttons ({role: 'cancel' | 'secondary' | 'action' | 'done', danger})
  // by the footer rule and says what breaks it: Cancel (ghost) first, then at most one secondary, then
  // the one action, which alone is coloured (orange, or red-tinted when it destroys). A dialog that
  // applies at once has no action and no Cancel: Done is its secondary.
  function footerPlan(buttons) {
    const of = role => buttons.filter(b => b.role === role);
    const errors = [];
    if (of('action').length > 1) errors.push('more than one action');
    if (of('secondary').length > 1) errors.push('more than one secondary');
    if (of('done').length && of('action').length) errors.push('Done beside an action');
    if (of('done').length && of('cancel').length) errors.push('Done beside Cancel');
    if (!of('action').length && !of('done').length) errors.push('no action and no Done');
    const order = [...of('cancel'), ...of('secondary'), ...of('done'), ...of('action')];
    const look = b => (b.role === 'cancel' ? 'ghost' : b.role === 'action' ? (b.danger ? 'danger' : 'primary') : 'secondary');
    return { order, looks: order.map(look), errors };
  }

  // DESTROYS and the rest map the first word of a question's action to its icon: the one that kind of
  // action has on its button or menu item.
  const VERB_ICONS = [
    [/^(delete|remove|discard|drop|clean|force)\b/i, 'trash'],
    [/^(stop|kill|end|cancel)\b/i, 'stop'],
    [/^(restart|reopen|revert|retry|reset)\b/i, 'refresh'],
    [/^(archive)\b/i, 'inbox'],
    [/^(move|take)\b/i, 'route'],
    [/^(approve|ready|mark)\b/i, 'check'],
    [/^(start|run|send)\b/i, 'play'],
    [/^(merge)\b/i, 'merge'],
    [/^(add|new|create)\b/i, 'plus'],
    [/^(commit|open)\b/i, 'pr'],
  ];
  // iconFor is the icon of a question whose action reads ok: its verb's, else the alert of a
  // destructive question and the help mark of any other.
  function iconFor(ok, danger) {
    const hit = VERB_ICONS.find(([re]) => re.test(String(ok || '').trim()));
    return hit ? hit[1] : danger ? 'alert' : 'help';
  }

  // contextLine is the header's one line: what the dialog acts on, its parts joined by a middle dot,
  // the empty ones left out.
  const contextLine = (...parts) => parts.flat().map(p => String(p == null ? '' : p).trim()).filter(Boolean).join(' · ');

  // trapNext is where Tab goes from the at-th of n stops (at < 0: none of them has the keyboard):
  // round, forward or back.
  function trapNext(at, n, back) {
    if (n <= 0) return -1;
    if (at < 0) return back ? n - 1 : 0;
    return (at + (back ? n - 1 : 1)) % n;
  }

  // plainEnter says whether plain Enter may take the action: only in a one-line dialog that destroys
  // nothing.
  const plainEnter = ({ danger = false, fields = 0, multiline = false } = {}) => !danger && !multiline && fields <= 1;

  // STEP_STATES are an in-dialog progress row's states and the icon each shows.
  const STEP_ICONS = { run: '', done: 'check', fail: 'x', wait: 'clock' };
  const stepState = s => (Object.prototype.hasOwnProperty.call(STEP_ICONS, s) ? s : 'wait');

  return { SIZES, sizeOf, widthOf, SPLIT, BLOCKS, splits, fitOf, linesOf, across, keyOf, keyLabel, footerPlan, iconFor, contextLine, trapNext, plainEnter, STEP_ICONS, stepState };
})();

if (typeof module !== 'undefined') module.exports = modalutil;
