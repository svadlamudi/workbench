// The accessibility lens as a gate (D50), on the sheets themselves: the theme and dialog tokens read
// at WCAG AA (text 4.5:1, icons 3:1) on every surface they sit on, more contrast lifts the dim greys,
// reduced motion stops everything and nothing outruns it, and the shared links, chips and buttons
// take a 24px target (.hit). test/browser/lens.html holds the same lens on the app as it draws.
// Run with: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const web = f => fs.readFileSync(path.join(__dirname, '..', 'web', f), 'utf8');
const APP_CSS = web('app.css');
const MODAL_CSS = web('modal.css');
const SHEETS = fs.readdirSync(path.join(__dirname, '..', 'web')).filter(f => f.endsWith('.css')).sort();
const SCRIPTS = fs.readdirSync(path.join(__dirname, '..', 'web')).filter(f => f.endsWith('.js')).sort();

// block is the custom properties of the rule whose selector is exactly sel, as name → value.
function block(css, sel) {
  const at = css.indexOf(sel + ' {');
  assert.ok(at >= 0, 'no rule ' + sel);
  const out = {};
  for (const decl of css.slice(at + sel.length + 2, css.indexOf('\n}', at)).replace(/\/\*[\s\S]*?\*\//g, '').split(';')) {
    const m = /^\s*(--[\w-]+)\s*:\s*([\s\S]+?)\s*$/.exec(decl);
    if (m) out[m[1]] = m[2];
  }
  return out;
}
const THEMES = {
  'material-darker': block(APP_CSS, ':root, :root[data-theme="material-darker"]'),
  'new-ui-dark': block(APP_CSS, ':root[data-theme="new-ui-dark"]'),
};
// resolved is a dialog token's colour as #RRGGBB: through shell.css's ramp and meanings, and a meaning's
// text form mixed with white
const SHELL = block(web('shell.css'), ':root');
function resolved(v) {
  const ref = /^var\((--[\w-]+)\)$/.exec(v || '');
  if (ref) return resolved(SHELL[ref[1]]);
  const mix = /^color-mix\(in srgb, var\((--[\w-]+)\) (\d+)%, #FFFFFF\)$/.exec(v || '');
  if (!mix) return v;
  const base = resolved(SHELL[mix[1]]), p = Number(mix[2]) / 100;
  return '#' + [1, 3, 5].map(i => Math.round(parseInt(base.slice(i, i + 2), 16) * p + 255 * (1 - p)).toString(16).padStart(2, '0').toUpperCase()).join('');
}
const DIALOG = Object.fromEntries(Object.entries(block(MODAL_CSS, ':root')).map(([k, v]) => [k, resolved(v)]));

// contrast is the WCAG contrast ratio of two opaque #RRGGBB colours.
function contrast(a, b) {
  const lum = hex => {
    const m = /^#([0-9a-f]{6})$/i.exec(hex);
    assert.ok(m, `${hex} is an opaque #RRGGBB`);
    const [r, g, bl] = [0, 2, 4].map(i => parseInt(m[1].slice(i, i + 2), 16) / 255).map(c => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}
const opaque = v => /^#[0-9a-f]{6}$/i.test(v || '');

// reads is the token pairs of t under their threshold: [fg, bg, need] → "fg on bg is n".
const reads = (t, pairs) => pairs.filter(([fg, bg]) => opaque(t[bg]))
  .map(([fg, bg, need]) => [fg, bg, need, contrast(t[fg], t[bg])]).filter(([, , need, r]) => r < need)
  .map(([fg, bg, need, r]) => `${fg} on ${bg} is ${r.toFixed(2)}, under ${need}`);

// media is the body of the first top-level @media (query) block of css.
function media(css, query) {
  const at = css.indexOf(`@media (${query}) {\n`);
  assert.ok(at >= 0, `no @media (${query}) block`);
  let depth = 0;
  for (let i = css.indexOf('{', at); i < css.length; i++) {
    if (css[i] === '{') depth++;
    else if (css[i] === '}' && --depth === 0) return css.slice(css.indexOf('{', at) + 1, i);
  }
  return '';
}

const SURFACES = ['--bg', '--panel', '--sidebar-bg', '--toolwin-bg', '--toolbar-bg', '--menu-bg', '--popup-bg', '--input-bg'];
test('every theme\'s text and icon tokens read at WCAG AA on every surface they sit on (G-22)', () => {
  const pairs = [
    ...SURFACES.flatMap(bg => [['--text', bg, 7], ['--text-dim', bg, 4.5], ['--text-dimmer', bg, 4.5], ['--icon', bg, 3]]),
    ...['--hover', '--row-hover'].flatMap(bg => [['--text', bg, 4.5], ['--text-dim', bg, 4.5], ['--icon', bg, 3]]),
    ['--tree-text', '--sidebar-bg', 4.5], ['--statusbar-text', '--statusbar-bg', 4.5],
    ['--on-accent', '--accent', 4.5], ['--on-accent', '--accent-hover', 4.5], ['--sel-text', '--sel', 4.5],
  ];
  for (const [id, t] of Object.entries(THEMES)) {
    for (const [fg, bg] of pairs) if (!/^--(hover|row-hover)$/.test(bg)) assert.ok(opaque(t[fg]) && opaque(t[bg]), `${id}: ${fg} and ${bg} are opaque colours`);
    assert.deepStrictEqual(reads(t, pairs), [], id);
  }
});

test('the dialogs\' text tokens read at WCAG AA on the sheet, its footer and its fields (G-22)', () => {
  const ink = ['--wm-ink', '--wm-ink-row', '--wm-dim', '--wm-label', '--wm-faint', '--wm-fail-ink', '--wm-work', '--wm-done', '--wm-block', '--wm-you'];
  const pairs = ['--wm-sheet', '--wm-foot', '--wm-field'].flatMap(bg => ink.map(fg => [fg, bg, 4.5]))
    .concat([['--wm-you-ink', '--wm-you', 4.5], ['--wm-on-ink', '--wm-on', 4.5]]);
  for (const [fg, bg] of pairs) assert.ok(opaque(DIALOG[fg]) && opaque(DIALOG[bg]), `${fg} and ${bg} are opaque colours`);
  assert.deepStrictEqual(reads(DIALOG, pairs), []);
});

test('reduced motion turns transitions off and ends every animation at once, everywhere (G-23)', () => {
  const body = media(APP_CSS, 'prefers-reduced-motion: reduce');
  assert.match(body, /\*, \*::before, \*::after \{/, 'one rule for every element and its pseudo-elements');
  for (const decl of ['animation-duration: .01ms !important', 'animation-iteration-count: 1 !important', 'transition-duration: 0s !important', 'transition-delay: 0s !important', 'scroll-behavior: auto !important']) {
    assert.ok(body.includes(decl), decl);
  }
});

test('nothing outruns reduced motion: no transition or animation is !important outside it, and a script that animates asks first (G-23)', () => {
  const loud = [];
  for (const f of SHEETS) {
    const css = web(f).replace(/\/\*[\s\S]*?\*\//g, '');
    // walk the blocks, knowing whether one sits under @media (prefers-reduced-motion: reduce)
    const stack = [];
    let from = 0;
    for (let i = 0; i < css.length; i++) {
      if (css[i] === '{') { stack.push(/prefers-reduced-motion:\s*reduce/.test(css.slice(from, i)) || stack.some(Boolean)); from = i + 1; }
      else if (css[i] === '}') { stack.pop(); from = i + 1; }
      else if (css[i] === ';' && !stack.some(Boolean)) {
        const m = /(?:^|[\s{;])((?:transition|animation)(?:-[\w-]+)?)\s*:\s*([^;{}]*?)\s*!important\s*$/.exec(css.slice(from, i));
        if (m && !/^(none|0m?s)$/.test(m[2])) loud.push(`${f}: ${m[1]}: ${m[2]} !important`);
        from = i + 1;
      }
    }
  }
  assert.deepStrictEqual(loud, [], 'an !important transition or animation beats the reduced-motion rule');
  const unasked = SCRIPTS.filter(f => /\.animate\(\s*\[/.test(web(f)) && !web(f).includes('prefers-reduced-motion'));
  assert.deepStrictEqual(unasked, [], 'a script that calls element.animate() checks prefers-reduced-motion first');
});

test('more contrast lifts the dim greys to the body text and the dialogs\' greys to their ink (G-22)', () => {
  const app = media(APP_CSS, 'prefers-contrast: more');
  assert.match(app, /:root, :root\[data-theme\] \{/, 'in every theme');
  for (const t of ['--text-dim', '--text-dimmer', '--tree-text', '--statusbar-text', '--icon']) assert.ok(app.includes(`${t}: var(--text)`), t);
  const modal = media(MODAL_CSS, 'prefers-contrast: more');
  for (const t of ['--wm-dim', '--wm-label', '--wm-faint']) assert.ok(modal.includes(`${t}: var(--wm-ink)`), t);
});

test('.hit gives a control smaller than --hit-min a square of that size around its middle, and the shared links, chips and buttons take it (G-34)', () => {
  assert.match(APP_CSS, /:root \{ --hit-min: 24px; \}/);
  const list = ':where(.hit, .tbtn, .sb-key, .sb-link, .sb-right > button, .pa-fc, .tp-link, .tb-icon, .icon-btn, .btn, .cb-rv-seg button, .cm-sec-open)';
  assert.ok(APP_CSS.includes(`${list} { position: relative; isolation: isolate; }`), 'at no weight, its own stacking so the area sits under the content');
  assert.ok(APP_CSS.includes(`${list}::after {\n  content: ""; position: absolute; z-index: -1; inset: min(0px, calc((100% - var(--hit-min)) / 2));\n}`));
  // the one rule beside it that moves the area and draws nothing: the status bar's keys rise inside the window
  const bar = '#statusbar :where(.sb-key, .sb-link, .sb-right > button)::after { translate: 0 -1.5px; }';
  assert.ok(APP_CSS.includes(bar), 'the status bar keys\' area stays inside the window');
  const taken = list.slice(':where('.length, -1).split(', ').filter(s => s !== '.hit');
  for (const f of SHEETS) {
    const css = web(f).split(bar).join('').split(list).join('').replace(/\/\*[\s\S]*?\*\//g, '');
    for (const sel of taken) {
      const cls = sel.replace(/^.*\./, '');
      assert.ok(!new RegExp(`\\.${cls}(?![\\w-])[^{},]*::?after`).test(css), `${f}: ${sel} draws its own ::after, where its larger area is`);
    }
  }
});

test('no pane, tree or switcher text is a literal low grey (L-11)', () => {
  const low = /(?:^|[;{\s])color:\s*#(?:7A7A7A|6E6E6E|5E5E5E)\b/gi;
  const found = ['rounds.css', 'comments.css', 'planpane.css', 'plan.css', 'pane.css', 'ticketpane.css', 'qapane.css', 'agentfeed.css', 'nav.css', 'wsswitch.css']
    .flatMap(f => [...web(f).matchAll(low)].map(m => `${f}: ${m[0].trim()}`));
  assert.deepStrictEqual(found, []);
});
