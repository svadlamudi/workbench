// wbutil.overflows (W120): an element's words past its content box by any part of a pixel, read from
// a Range of its contents as laid out, where scrollWidth and clientWidth, whole pixels, round a
// fraction away. Here on stand-in elements of the boxes a browser lays out (the browser test,
// test/browser/overflows.html, reads Chrome's own); every site that tests a cut calls it (one
// implementation). Run with: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { overflows } = require('../web/wbutil.js');

// rect is a box from left to right, 16px high (none when as wide as nothing)
const rect = (l, r) => ({ left: l, right: r, width: r - l, height: l === r ? 0 : 16 });
// text is a stand-in text node laid out from left to right; node a stand-in element of a border box
// and style (overflow, position, display), its children kids
const text = (left, right) => ({ nodeType: 3, rect: rect(left, right) });
const node = ({ left, right, overflow = 'visible', position = 'static', display = 'inline', shown = true, kids = [] }) =>
  ({ nodeType: 1, rect: rect(left, right), shown, style: { overflowX: overflow, position, display }, childNodes: kids });
// el is a stand-in element: its border box at left..right, its borders and padding, and its children
// (by default one text, its words at words.left..words.right); shown false for one not drawn
const el = ({ left = 10, right = 110, border = 1, padding = 4, words = { left: 15, right: 105 }, kids, shown = true, direction = 'ltr' } = {}) => {
  const style = { direction, borderLeftWidth: `${border}px`, borderRightWidth: `${border}px`, paddingLeft: `${padding}px`, paddingRight: `${padding}px` };
  const e = {
    nodeType: 1,
    childNodes: kids || (words ? [text(words.left, words.right)] : []),
    getClientRects: () => (shown ? [rect(left, right)] : []),
    getBoundingClientRect: () => rect(left, right),
  };
  e.ownerDocument = {
    createRange: () => { let n = null; return { selectNodeContents: t => { assert.strictEqual(t.nodeType, 3, 'a Range of a text'); n = t; }, getBoundingClientRect: () => n.rect }; },
    defaultView: { getComputedStyle: n => (n === e ? style : n.style) },
  };
  // a stand-in child answers its rects as an element does
  const wire = n => { for (const c of n.childNodes || []) if (c.nodeType === 1) { c.getClientRects = () => (c.shown && c.style.display !== 'contents' ? [c.rect] : []); c.getBoundingClientRect = () => c.rect; wire(c); } };
  wire(e);
  return e;
};

test('words up to the content box fit; past its end by any part of a pixel over 0.01, they are cut', () => {
  // the content box of el(): 10 + 1 + 4 = 15 to 110 - 1 - 4 = 105, 90px
  for (const [words, want] of [
    [{ left: 15, right: 105 }, false],
    [{ left: 15, right: 105.01 }, false],
    [{ left: 15, right: 105.4 }, true],
    [{ left: 15, right: 106 }, true],
    [{ left: 15, right: 60 }, false],
    // past the start edge (a negative margin set there on purpose): not cut
    [{ left: 9, right: 105 }, false],
    // past its right edge though no wider (shifted: its right edge tells)
    [{ left: 20, right: 105.4 }, true],
  ]) assert.strictEqual(overflows(el({ words })), want, JSON.stringify(words));
});

test('0.4px short is cut, where a rounded scrollWidth reads it whole', () => {
  // what scrollWidth > clientWidth + 1 sees of it: the words' 90.4px round to 90, the box's 90
  const e = el({ words: { left: 15, right: 105.4 } });
  assert.strictEqual(Math.round(90.4) > 90 + 1, false);
  assert.strictEqual(overflows(e), true);
});

test('a right-to-left line is cut at its left, its end', () => {
  assert.strictEqual(overflows(el({ direction: 'rtl', words: { left: 14.6, right: 105 } })), true);
  assert.strictEqual(overflows(el({ direction: 'rtl', words: { left: 15, right: 106 } })), false);
  assert.strictEqual(overflows(el({ direction: 'rtl', words: { left: 15, right: 105 } })), false);
});

test('borders and padding are out of the room', () => {
  assert.strictEqual(overflows(el({ border: 0, padding: 0, words: { left: 10, right: 110 } })), false);
  assert.strictEqual(overflows(el({ border: 0, padding: 6, words: { left: 16, right: 104.5 } })), true);
  assert.strictEqual(overflows(el({ border: 2, padding: 0, words: { left: 12, right: 108 } })), false);
  assert.strictEqual(overflows(el({ border: 2, padding: 0, words: { left: 12, right: 108.4 } })), true);
});

test('nothing is cut in an element not drawn, with nothing drawn in it, or none', () => {
  assert.strictEqual(overflows(el({ shown: false, words: { left: 15, right: 200 } })), false);
  assert.strictEqual(overflows(el({ words: null, padding: 60 })), false);
  assert.strictEqual(overflows(null), false);
  assert.strictEqual(overflows(undefined), false);
});

test('a row of boxes: drawn boxes count, words a box clips do not, a box out of the flow does not', () => {
  // a crumb with its ellipsis (overflow hidden) whose words run past the row: its box is drawn, its words not
  const crumb = words => node({ left: 15, right: 100, overflow: 'hidden', kids: [text(15, words)] });
  assert.strictEqual(overflows(el({ kids: [crumb(140)] })), false);
  // a cell past the row's content box by 0.4px
  assert.strictEqual(overflows(el({ kids: [crumb(140), node({ left: 100, right: 105.4, overflow: 'hidden' })] })), true);
  // an inline span (overflow visible) whose words run past: they are drawn, so they count
  assert.strictEqual(overflows(el({ kids: [node({ left: 15, right: 100, kids: [text(15, 105.4)] })] })), true);
  // a box of display: contents is read through to its children
  assert.strictEqual(overflows(el({ kids: [node({ left: 0, right: 0, display: 'contents', kids: [text(15, 105.4)] })] })), true);
  // a popover (absolute) or a cell not drawn is not the row's contents
  assert.strictEqual(overflows(el({ kids: [crumb(140), node({ left: 15, right: 300, position: 'absolute' }), node({ left: 15, right: 300, shown: false })] })), false);
});

test('the sites that test a cut call it, with no Range test or rounded one of their own', () => {
  const read = f => fs.readFileSync(path.join(__dirname, '..', 'web', f), 'utf8');
  // the w120a sites: the header's chip (wordShows, fitChip's cut), the pane heads (fitHead) and the status bar (fitStatusBar)
  const sites = { 'wsheader.js': 2, 'pane.js': 1, 'app.js': 3 };
  for (const [f, n] of Object.entries(sites)) {
    const src = read(f);
    assert.ok((src.match(/wbutil\.overflows/g) || []).length >= n, `${f} calls wbutil.overflows`);
    assert.ok(!/selectNodeContents/.test(src), `${f} has no Range test of its own`);
  }
  const ws = read('wsheader.js'), app = read('app.js');
  assert.ok(!/cd\.scrollWidth|e\.scrollWidth > e\.clientWidth/.test(ws), 'wsheader.js: no rounded cut test');
  const fit = app.slice(app.indexOf('function fitStatusBar'), app.indexOf('\n}\n', app.indexOf('function fitStatusBar')));
  assert.ok(!/\.scrollWidth/.test(fit), 'fitStatusBar: no rounded cut test');
});
