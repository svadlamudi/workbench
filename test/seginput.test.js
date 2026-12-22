// A segmented control's hidden inputs (seg-radios): the input under each option of Pull in latest
// main's strategies, Send round's verdict, scope and update modes and Reword's presets carries
// .seg-in, and one rule, app.css's `input.seg-in { opacity: 0 !important; }`, keeps every such input
// unpainted in every state; app.css alone settles a control whose inputs are disabled (seg-settled). These tests read web/ and fail on a stylesheet that hides an input by
// opacity any other way (it would show again under the dialogs' rule for a disabled radio, as Pull in
// latest main's did once it sent), and on a segmented control's input without .seg-in. Run with:
// node --test test/
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const WEB = path.join(__dirname, '..', 'web');
const read = f => fs.readFileSync(path.join(WEB, f), 'utf8');
const files = ext => fs.readdirSync(WEB).filter(f => f.endsWith(ext));
const OWNER = 'input.seg-in';

// hidingRules are a stylesheet's rules that set opacity 0 on a selector naming an input: [selector, body]
function hidingRules(css) {
  const out = [];
  for (const m of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const sel = m[1].trim().replace(/\s+/g, ' ');
    if (/\binput\b/.test(sel) && /(^|;)\s*opacity\s*:\s*0(\.0*)?\s*(!important\s*)?(;|$)/.test(m[2].trim())) out.push([sel, m[2].trim()]);
  }
  return out;
}

// SEGS are the class names of the segmented controls built on hidden inputs
const SEGS = ['pm-seg', 'rs-useg', 'rs-v', 'rs-s'];

// segInputs are each `<input` a script writes inside one of SEGS: [file:line, the input's tag]
function segInputs(file, src) {
  const out = [];
  for (const m of src.matchAll(new RegExp(`class="(?:${SEGS.join('|')})"`, 'g'))) {
    const at = src.indexOf('<input', m.index);
    if (at < 0 || at - m.index > 400) continue;
    const tag = src.slice(at, src.indexOf('>', at) + 1), line = src.slice(0, at).split('\n').length;
    out.push([`${file}:${line}`, tag]);
  }
  return out;
}

test('hidingRules finds a rule that hides an input by opacity, and no other', () => {
  const cases = [
    ['.pm-dialog .form .pm-seg input { position: absolute; opacity: 0; }', [['.pm-dialog .form .pm-seg input', 'position: absolute; opacity: 0;']]],
    ['input.seg-in { opacity: 0 !important; }', [['input.seg-in', 'opacity: 0 !important;']]],
    ['.a input:disabled { opacity: .5; }', []],
    ['.a .b { opacity: 0; }', []],
    ['@media (x) { .a input { opacity: 0 } }', [['.a input', 'opacity: 0']]],
    ['/* .a input { opacity: 0 } */ .b { color: red }', []],
  ];
  for (const [css, want] of cases) assert.deepStrictEqual(hidingRules(css), want, css);
});

test('segInputs reads the input a segmented control holds', () => {
  const src = '<span class="pm-seg" role="radiogroup">${x.map(o => `<label title="t"><input class="seg-in" type="radio" name="a">`)}</span>\n<label class="rs-v"><input type="radio" name="v">';
  assert.deepStrictEqual(segInputs('x.js', src), [['x.js:1', '<input class="seg-in" type="radio" name="a">'], ['x.js:2', '<input type="radio" name="v">']]);
});

test('only input.seg-in hides an input, and it does so over every other rule', () => {
  const found = files('.css').flatMap(f => hidingRules(read(f)).map(([sel, body]) => [f, sel, body]));
  assert.deepStrictEqual(found.filter(([, sel]) => sel !== OWNER), [], 'a rule hides an input by opacity: mark the input .seg-in instead');
  assert.deepStrictEqual(found.filter(([, sel]) => sel === OWNER).map(([f, , body]) => [f, body]), [['app.css', 'opacity: 0 !important;']]);
});

test('every input of a segmented control is .seg-in', () => {
  const all = files('.js').flatMap(f => segInputs(f, read(f)));
  assert.ok(all.length >= 6, `the segmented controls' inputs were found: ${all.length}`);
  assert.deepStrictEqual(all.filter(([, tag]) => !/\bclass="[^"]*\bseg-in\b/.test(tag)), []);
});

test('app.css alone settles a disabled segmented control: no pointer, the unchosen options in the disabled text and inert', () => {
  const css = read('app.css').replace(/\/\*[\s\S]*?\*\//g, '');
  for (const rule of [
    'label:has(> input.seg-in:disabled), input.seg-in:disabled { cursor: default !important; }',
    'label:not(.off):has(> input.seg-in:disabled:not(:checked)) { color: var(--text-disabled) !important; pointer-events: none !important; }',
    'label:not(.off) > input.seg-in:disabled:not(:checked) ~ *, label:not(.off) > input.seg-in:disabled:not(:checked) ~ * * { color: inherit !important; }',
  ]) assert.ok(css.includes(rule), rule);
  const others = files('.css').filter(f => f !== 'app.css').flatMap(f => [...read(f).matchAll(/([^{}]+)\{[^{}]*\}/g)].map(m => [f, m[1].trim()]))
    .filter(([, sel]) => /(pm-seg|rs-useg|rs-v|rs-s)\b[^,]*:disabled|:has\(input:disabled\)/.test(sel) && /(pm-seg|rs-useg|rs-v|rs-s)\b/.test(sel));
  assert.deepStrictEqual(others, [], 'a control settles itself: leave it to app.css');
});

