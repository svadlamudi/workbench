// Tests for web/reviewutil.js's review tab modes: which keys review and which type while reviewing
// and while editing the current version in the tab, the keys that switch between the two, and the
// files the tab cannot edit. Run with: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const { reviewutil: r } = require('../web/reviewutil.js');

// key builds a keydown: modifiers in a string ('ctrl', 'meta', 'alt', 'shift'), code from the key.
const key = (k, mods = '', code) => ({
  key: k, code: code || (/^[a-z]$/i.test(k) ? 'Key' + k.toUpperCase() : /^\d$/.test(k) ? 'Digit' + k : k),
  ctrlKey: mods.includes('ctrl'), metaKey: mods.includes('meta'), altKey: mods.includes('alt'), shiftKey: mods.includes('shift'),
});
const name = e => `${e.key} ${e.code} ${['ctrl', 'meta', 'alt', 'shift'].filter(m => e[m + 'Key']).join('+')}`;
const expect = (ctx, cases) => { for (const [e, want] of cases) assert.strictEqual(r.reviewKey(e, ctx), want, `${name(e)} with ${JSON.stringify(ctx)}`); };

test('reviewing, the single letters review on both sides, as they always did', () => {
  const cases = [
    [key('x'), 'toggle'], [key('Y', 'shift'), 'toggleFile'], [key('u'), 'filter'], [key('d'), 'oldCode'], [key('c'), 'comment'],
    [key('≈', 'alt', 'KeyX'), 'toggle'], [key('ç', 'alt', 'KeyC'), null], [key('e'), null], [key('Enter'), null], [key('Escape'), null],
    [key('z', 'meta'), 'undo'], [key('ArrowRight', 'ctrl meta'), 'revert'], [key('ArrowRight', 'ctrl alt'), 'revert'], [key('ArrowDown', 'meta'), 'jump'],
  ];
  expect({ mode: 'review', mac: true }, cases);
  for (const [e, want] of cases) assert.strictEqual(r.reviewKey(e), want, `${name(e)} without a context is reviewing`);
});

test('editing, the text being edited types the letters, Enter and Cmd+Z; the review keys take Alt', () => {
  const typing = { mode: 'edit', typing: true, mac: true };
  expect(typing, [
    [key('x'), null], [key('y'), null], [key('X', 'shift'), null], [key('u'), null], [key('d'), null], [key('c'), null], [key('e'), null], [key('Enter'), null],
    [key('≈', 'alt', 'KeyX'), 'toggle'], [key('Ω', 'alt', 'KeyY'), 'toggle'], [key('˛', 'alt shift', 'KeyX'), 'toggleFile'], [key('¨', 'alt', 'KeyU'), 'filter'],
    [key('∂', 'alt', 'KeyD'), 'oldCode'], [key('ç', 'alt', 'KeyC'), 'comment'], [key('Ç', 'alt shift', 'KeyC'), null],
    [key('z', 'meta'), null], [key('Z', 'meta shift'), null], [key('x', 'meta'), null], [key('c', 'meta'), null],
  ]);
});

test('editing, the differences, Jump to Source, the zoom and the menu keep their keys', () => {
  expect({ mode: 'edit', typing: true, mac: true }, [
    [key('F7'), 'next'], [key('F7', 'shift'), 'prev'], [key('ArrowDown', 'alt'), 'next'], [key('ArrowUp', 'alt'), 'prev'],
    [key('ArrowDown', 'meta'), 'jump'], [key('F4'), 'jump'], [key('0', 'meta'), 'zoomReset'], [key('F10', 'shift'), 'menu'],
    [key('ArrowDown'), null], [key('ArrowUp', 'alt shift'), null],
  ]);
});

test('editing, only the revert key the platform shows reverts, as Ctrl+Alt+Right moves by word part on macOS', () => {
  expect({ mode: 'edit', typing: true, mac: true }, [[key('ArrowRight', 'ctrl meta'), 'revert'], [key('ArrowRight', 'ctrl alt'), null]]);
  expect({ mode: 'edit', typing: true, mac: false }, [[key('ArrowRight', 'ctrl alt'), 'revert'], [key('ArrowRight', 'ctrl meta'), null]]);
  expect({ mode: 'edit', typing: true, mac: true }, [[key('ArrowRight', 'ctrl meta shift'), null], [key('ArrowRight', 'meta'), null]]);
});

test('editing, the base side, where nothing types, keeps the single letters but not the revert undo', () => {
  expect({ mode: 'edit', typing: false, mac: true }, [
    [key('x'), 'toggle'], [key('X', 'shift'), 'toggleFile'], [key('u'), 'filter'], [key('d'), 'oldCode'], [key('c'), 'comment'],
    [key('≈', 'alt', 'KeyX'), 'toggle'], [key('ç', 'alt', 'KeyC'), null], [key('ArrowRight', 'ctrl alt'), 'revert'], [key('z', 'meta'), null],
  ]);
});

test('E or Enter edits, Esc goes back to reviewing', () => {
  const mode = (e, ctx) => r.modeKey(e, ctx);
  assert.strictEqual(mode(key('e'), { mode: 'review' }), 'edit');
  assert.strictEqual(mode(key('Enter'), { mode: 'review' }), 'edit');
  assert.strictEqual(mode(key('Enter', '', 'NumpadEnter'), { mode: 'review' }), 'edit');
  assert.strictEqual(mode(key('у', '', 'KeyE'), { mode: 'review' }), 'edit', 'another keyboard layout');
  assert.strictEqual(mode(key('Escape'), { mode: 'review' }), '', 'reviewing, Esc is the app’s: a menu, the bottom panel');
  assert.strictEqual(mode(key('Escape'), { mode: 'edit', typing: true }), 'review');
  assert.strictEqual(mode(key('Escape'), { mode: 'edit', typing: false }), 'review', 'from the base side too');
  assert.strictEqual(mode(key('e'), { mode: 'edit', typing: true }), '', 'E types in the text being edited');
  assert.strictEqual(mode(key('Enter'), { mode: 'edit', typing: true }), '', 'so does Enter');
  assert.strictEqual(mode(key('e'), { mode: 'edit', typing: false }), 'edit', 'from the base side: over to the current version');
  for (const k of [key('x'), key('Tab'), key(' ', '', 'Space'), key('F7')]) assert.strictEqual(mode(k, { mode: 'review' }), '', name(k));
});

test('no mode switch while a widget, a comment box or a menu takes the key, with a modifier, or composing', () => {
  const mode = (e, ctx) => r.modeKey(e, ctx);
  assert.strictEqual(mode(key('Escape'), { mode: 'edit', typing: true, taken: true }), '', 'Esc closes the find widget, the suggestions, the menu first');
  assert.strictEqual(mode(key('Escape'), { mode: 'edit', typing: false, taken: true }), '');
  assert.strictEqual(mode(key('Enter'), { mode: 'review', taken: true }), '', 'Enter in a comment box, the find widget or a menu is theirs');
  assert.strictEqual(mode(key('e'), { mode: 'review', taken: true }), '');
  for (const k of [key('Enter', 'shift'), key('Enter', 'meta'), key('Enter', 'ctrl'), key('e', 'alt'), key('e', 'meta'), key('E', 'shift'), key('Escape', 'shift'), key('Escape', 'alt')]) {
    assert.strictEqual(mode(k, { mode: k.key === 'Escape' ? 'edit' : 'review' }), '', name(k));
  }
  assert.strictEqual(mode({ ...key('Enter'), isComposing: true }, { mode: 'review' }), '', 'an IME commits with Enter');
  assert.strictEqual(mode({ ...key('Escape'), keyCode: 229 }, { mode: 'edit', typing: true }), '');
});

test('refuses to edit, saying why, where there is no current version that can be saved', () => {
  const base = { exists: true, commit: 'c0ffee00aa', short: 'c0ffee00', label: 'origin/main', content: 'x' };
  const file = { writable: true, reason: '' };
  const why = (b, cur, f = file) => r.editRefusal(r.viewOf(b, cur), f, 'a.go');
  assert.strictEqual(why(base, { exists: true }), '', 'a diff');
  assert.strictEqual(why({ ...base, exists: false }, { exists: true }), '', 'a new file');
  assert.strictEqual(why({ exists: false, commit: '' }, { exists: true }), '', 'no base version');
  assert.strictEqual(why(base, { exists: false }), 'a.go is deleted: there is no current version to edit');
  assert.strictEqual(why({ ...base, binary: true }, { exists: false }), 'a.go is deleted: there is no current version to edit', 'a binary file, deleted');
  assert.strictEqual(why(base, { exists: true, binary: true }), 'a.go is binary: there is no text to edit');
  assert.strictEqual(why(base, { exists: true, binary: true, large: true }), 'a.go is too large to edit here');
  assert.strictEqual(why({ ...base, exists: false }, { exists: false }), 'a.go has no current version to edit', 'gone');
  assert.strictEqual(why({ error: 'boom' }, { exists: true }), 'a.go has no current version to edit', 'the base failed to load');
  assert.strictEqual(why(base, { error: 'nope' }), 'a.go has no current version to edit', 'the file failed to load');
  assert.strictEqual(why(base, { exists: true }, null), 'a.go has no current version to edit', 'no file state');
  assert.strictEqual(why(base, { exists: true }, { writable: false, reason: 'inside .git' }), 'Read-only: inside .git');
  assert.strictEqual(why(base, { exists: true }, { writable: false, reason: '' }), 'a.go is read-only');
  assert.strictEqual(r.editRefusal({ kind: 'loading', left: null, right: null }, null, 'a.go'), 'a.go is still loading');
  assert.strictEqual(r.editRefusal({ kind: 'loading', left: null, right: null }, null), 'The file is still loading');
});

test('shows the keys of the mode', () => {
  const actions = ['toggle', 'toggleFile', 'filter', 'oldCode', 'comment', 'undo', 'next', 'revert', 'jump', 'edit', 'review'];
  assert.deepStrictEqual(actions.map(a => r.kbd(a, true, 'edit')), ['⌥X', '⌥⇧X', '⌥U', '⌥D', '⌥C', '', 'F7', '⌃⌘→', '⌘↓', 'E', 'Esc']);
  assert.deepStrictEqual(actions.map(a => r.kbd(a, true)), ['X', '⇧X', 'U', 'D', 'C', '⌘Z', 'F7', '⌃⌘→', '⌘↓', 'E', 'Esc']);
  assert.deepStrictEqual([r.kbd('comment', false, 'edit'), r.kbd('toggleFile', false, 'edit'), r.kbd('undo', false, 'review')], ['Alt+C', 'Alt+Shift+X', 'Ctrl+Z']);
});
