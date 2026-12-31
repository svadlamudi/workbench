// Tests for the colour themes: web/theme.js (the themes, the one kept, the terminals' colours),
// app.css's tokens (every theme defines them all, the stylesheets use nothing else, login.html's
// copy matches) and the Monaco themes of web/editorutil.js, Material Darker's built from GoLand's
// scheme. Run with: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const themes = require('../web/theme.js');
const u = require('../web/editorutil.js');

const web = f => fs.readFileSync(path.join(__dirname, '..', 'web', f), 'utf8');
const APP_CSS = web('app.css');
// The stylesheets, whose colours are all tokens
const STYLED = ['app.css', 'workbench.css', 'editor.css', 'groups.css', 'review.css', 'agent.css', 'walkthrough.css', 'findinfiles.css', 'gitpanel.css', 'terminal.css', 'dashboard.css', 'reviewboard.css', 'taskwork.css', 'askspace.css', 'attach.css', 'prs.css', 'plan.css', 'artifacts.css', 'palette.css'];

// block is the declarations of the rule whose selector is exactly sel, as name → value.
function block(css, sel) {
  const at = css.indexOf(sel + ' {');
  assert.ok(at >= 0, 'no rule ' + sel);
  const body = css.slice(at + sel.length + 2, css.indexOf('\n}', at));
  const out = {};
  for (const decl of body.replace(/\/\*[\s\S]*?\*\//g, '').split(';')) {
    const m = /^\s*(--[\w-]+)\s*:\s*([\s\S]+?)\s*$/.exec(decl);
    if (m) out[m[1]] = m[2];
  }
  return out;
}
const TOKENS = {
  'material-darker': block(APP_CSS, ':root, :root[data-theme="material-darker"]'),
  'new-ui-dark': block(APP_CSS, ':root[data-theme="new-ui-dark"]'),
};
const SHARED = block(APP_CSS, ':root');
// shell.css's :root: the six meanings, their derived forms and the neutral ramp (docs/frontend.md › Colour)
const SHELL = block(web('shell.css'), ':root');

// luminance is the WCAG relative luminance of an opaque #RRGGBB colour.
function luminance(hex) {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  assert.ok(m, hex + ' is not an opaque colour');
  const [r, g, b] = [0, 2, 4].map(i => parseInt(m[1].slice(i, i + 2), 16) / 255).map(c => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const contrast = (a, b) => { const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

test('lists the themes, Material Darker first and the default', () => {
  assert.deepStrictEqual(themes.LIST.map(t => t.id), ['material-darker', 'new-ui-dark']);
  assert.strictEqual(themes.DEFAULT, 'material-darker');
  assert.strictEqual(themes.pick('new-ui-dark'), 'new-ui-dark');
  assert.strictEqual(themes.pick('dark'), 'material-darker', 'an id no theme has');
  assert.strictEqual(themes.pick(undefined), 'material-darker');
  assert.strictEqual(themes.name('new-ui-dark'), 'New UI Dark');
  assert.strictEqual(themes.monaco('material-darker'), 'cb-material-darker');
  assert.strictEqual(themes.monaco('new-ui-dark'), 'cb-dark');
  assert.strictEqual(themes.monaco('light'), 'cb-material-darker');
  assert.strictEqual(themes.current(), 'material-darker', 'without a page, the default');
});

test('keeps the theme picked in storage, and falls back to the default when storage fails', () => {
  const mem = () => { const m = new Map(); return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), m }; };
  const s = mem();
  assert.strictEqual(themes.stored(() => s), 'material-darker', 'nothing kept yet');
  themes.store(() => s, 'new-ui-dark');
  assert.strictEqual(s.m.get('cb.theme'), '"new-ui-dark"', 'JSON, as app.js keeps its settings');
  assert.strictEqual(themes.stored(() => s), 'new-ui-dark');
  themes.store(() => s, 'solarized');
  assert.strictEqual(themes.stored(() => s), 'material-darker', 'an unknown theme is stored as the default');
  s.m.set('cb.theme', '{oops');
  assert.strictEqual(themes.stored(() => s), 'material-darker', 'not JSON');
  s.m.set('cb.theme', '"light"');
  assert.strictEqual(themes.stored(() => s), 'material-darker', 'a theme there is no more');
  const blocked = () => { throw new Error('SecurityError'); };
  assert.strictEqual(themes.stored(blocked), 'material-darker');
  assert.doesNotThrow(() => themes.store(blocked, 'new-ui-dark'));
  assert.doesNotThrow(() => themes.store(() => ({ setItem() { throw new Error('QuotaExceededError'); } }), 'new-ui-dark'));
});

test('gives each theme the terminal colours xterm.js needs, Material Darker the scheme\'s console', () => {
  const keys = ['background', 'foreground', 'cursor', 'cursorAccent', 'selectionBackground', 'selectionInactiveBackground',
    'black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white',
    'brightBlack', 'brightRed', 'brightGreen', 'brightYellow', 'brightBlue', 'brightMagenta', 'brightCyan', 'brightWhite'];
  for (const { id } of themes.LIST) {
    const t = themes.terminal(id);
    for (const k of keys) assert.match(t[k] || '', HEX, `${id} ${k}`);
    assert.ok(contrast(t.foreground, t.background) >= 7, `${id}: text on the terminal`);
    for (const k of ['selectionBackground', 'selectionInactiveBackground']) assert.strictEqual(t[k].length, 9, `${id} ${k} is translucent`);
    t.background = '#FFFFFF';
    assert.notStrictEqual(themes.terminal(id).background, '#FFFFFF', 'a copy each time');
  }
  const m = themes.terminal('material-darker');
  // CONSOLE_BACKGROUND_KEY, CONSOLE_NORMAL_OUTPUT, CARET_COLOR and the CONSOLE_*_OUTPUT colours
  assert.deepStrictEqual([m.background, m.foreground, m.cursor], ['#1A1A1A', '#EEFFFF', '#FFCC00']);
  assert.deepStrictEqual([m.red, m.green, m.yellow, m.blue, m.magenta, m.cyan, m.white, m.brightWhite],
    ['#FF5370', '#C3E88D', '#FFCB6B', '#82AAFF', '#C792EA', '#89DDFF', '#616161', '#F8F8F0']);
  assert.strictEqual(m.background, TOKENS['material-darker']['--term-bg'], 'the terminal pane is the terminal\'s colour');
  const n = themes.terminal('new-ui-dark');
  assert.deepStrictEqual([n.background, n.foreground, n.red, n.brightWhite], ['#1E1F22', '#BCBEC4', '#F0524F', '#FFFFFF'], 'today\'s colours');
  assert.strictEqual(n.background, TOKENS['new-ui-dark']['--term-bg']);
});

test('every theme defines the same tokens, and the stylesheets use only defined ones', () => {
  const names = Object.keys(TOKENS['material-darker']).sort();
  assert.ok(names.length > 60);
  assert.deepStrictEqual(Object.keys(TOKENS['new-ui-dark']).sort(), names, 'New UI Dark defines what Material Darker does');
  for (const n of names) assert.ok(!(n in SHARED), n + ' is themed and shared');
  // Set by the scripts (app.js as it lays out, dashboard.js on cards and sections, artifacts.js on a
  // capture's frame and the swipe's divider) or by the rules that use them
  const runtime = new Set(['--rp-w', '--fit-from', '--lstrip-h', '--rp-room', '--mdzoom', '--secs-w', '--lane-fit', '--dd-w', '--tint', '--af-iw', '--af-ih', '--af-cut']);
  for (const f of [...STYLED, 'claude.js']) {
    const css = web(f);
    const local = new Set([...css.matchAll(/(--[\w-]+)\s*:/g)].map(m => m[1]));
    for (const [, name] of css.matchAll(/var\((--[\w-]+)/g)) {
      assert.ok(names.includes(name) || name in SHARED || name in SHELL || local.has(name) || runtime.has(name), `${f} uses ${name}, which nothing defines`);
    }
  }
});

test('the stylesheets name no colour but in the theme tokens', () => {
  const literal = /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?)\(/gi;
  for (const f of STYLED) {
    let css = web(f).replace(/\/\*[\s\S]*?\*\//g, '');
    if (f === 'app.css') {
      for (const sel of [':root, :root[data-theme="material-darker"]', ':root[data-theme="new-ui-dark"]', ':root']) {
        const at = css.indexOf(sel + ' {');
        css = css.slice(0, at) + css.slice(css.indexOf('\n}', at) + 2);
      }
    }
    // the fades of the workspace strip are masks, whose colour is only their opacity
    const lines = css.split('\n').filter(l => !/mask-image: linear-gradient/.test(l));
    for (const l of lines) assert.deepStrictEqual(l.match(literal), null, `${f}: ${l.trim().slice(0, 120)}`);
  }
  const ask = /style\.textContent = `([\s\S]*?)`/.exec(web('claude.js'));
  assert.ok(ask, 'claude.js has its stylesheet');
  assert.deepStrictEqual(ask[1].match(literal), null, 'claude.js\'s stylesheet');
});

test('the tokens are colours, and the main pairs read', () => {
  for (const [id, t] of Object.entries(TOKENS)) {
    for (const [n, v] of Object.entries(t)) {
      assert.ok(HEX.test(v) || /^rgba\(\d+,\d+,\d+,(?:0|1|0?\.\d+)\)$/.test(v) || v === 'transparent' || /^linear-gradient\(/.test(v), `${id} ${n}: ${v}`);
    }
    const c = (fg, bg) => contrast(t[fg], t[bg]);
    for (const bg of ['--bg', '--panel', '--sidebar-bg', '--toolwin-bg', '--toolbar-bg', '--menu-bg', '--popup-bg', '--input-bg']) {
      assert.ok(c('--text', bg) >= 7, `${id}: --text on ${bg} is ${c('--text', bg).toFixed(2)}`);
      assert.ok(c('--text-dim', bg) >= 3, `${id}: --text-dim on ${bg} is ${c('--text-dim', bg).toFixed(2)}`);
    }
    assert.ok(c('--tree-text', '--sidebar-bg') >= 3, `${id}: the tree`);
    assert.ok(c('--statusbar-text', '--statusbar-bg') >= 3, `${id}: the status bar`);
    assert.ok(c('--code', '--bg') >= 7, `${id}: code`);
    assert.ok(c('--sel-text', '--sel') >= 4.5, `${id}: a selected row`);
    assert.ok(c('--on-accent', '--accent') >= 3, `${id}: a primary button`);
    assert.ok(c('--on-bright', '--mark') >= 4.5, `${id}: a step badge`);
    for (const fg of ['--link', '--warn', '--chg-add-text', '--chg-mod-text']) assert.ok(c(fg, '--bg') >= 4.5, `${id}: ${fg} on --bg is ${c(fg, '--bg').toFixed(2)}`);
    // the meanings (shell.css): marks at 3:1, their text forms (mixed with white) at 4.5:1
    for (const m of ['--you', '--work', '--done', '--fail', '--wait']) {
      assert.ok(contrast(SHELL[m], t['--bg']) >= 3, `${id}: ${m} on --bg is ${contrast(SHELL[m], t['--bg']).toFixed(2)}`);
      const mix = /^color-mix\(in srgb, var\((--[\w-]+)\) (\d+)%, #FFFFFF\)$/.exec(SHELL[m + '-text']);
      assert.ok(mix && mix[1] === m, `${m}-text is mixed from ${m}`);
      const text = '#' + [1, 3, 5].map(i => Math.round(parseInt(SHELL[m].slice(i, i + 2), 16) * mix[2] / 100 + 255 * (100 - mix[2]) / 100).toString(16).padStart(2, '0')).join('');
      assert.ok(contrast(text, t['--bg']) >= 4.5, `${id}: ${m}-text on --bg is ${contrast(text, t['--bg']).toFixed(2)}`);
    }
    // marks and fills, not text
    for (const fg of ['--accent', '--focus', '--mark', '--chg-add', '--chg-mod', '--chg-del']) assert.ok(c(fg, '--bg') >= 3, `${id}: ${fg} on --bg is ${c(fg, '--bg').toFixed(2)}`);
  }
  // Material Darker is the reference's palette: the UI's background and foreground, its darker tool
  // windows, selection, separators, and the bright neutral that took the accent's place in r14; its dim grey is lifted from the reference's
  // #727272 to read at 4.5:1 (lens.test.js holds the WCAG thresholds)
  const m = TOKENS['material-darker'];
  assert.deepStrictEqual([m['--bg'], m['--text'], m['--sidebar-bg'], m['--sel'], m['--border-soft'], m['--accent'], m['--text-dim'], m['--text-disabled']],
    ['#212121', '#B0BEC5', '#1A1A1A', '#404040', '#292929', '#EDEDED', '#999999', '#474747']);
});

test('the login page takes its tokens from the themes and the shell\'s mark, and follows the theme picked', () => {
  const html = web('login.html');
  const style = /<style>([\s\S]*?)<\/style>/.exec(html)[1];
  // inner reads one of the page's own blocks, indented in its <style>
  const inner = sel => { const at = style.indexOf(sel + ' {'); assert.ok(at >= 0, 'no rule ' + sel); return block(style.slice(at, style.indexOf('\n  }', at)).replace(/^\s+/, '') + '\n}', sel.trim()); };
  const own = inner('  :root');
  const shell = block(web('shell.css'), ':root');
  assert.ok(Object.keys(own).length >= 10);
  for (const [n, v] of Object.entries(own)) assert.strictEqual(v, TOKENS['material-darker'][n] || SHARED[n] || shell[n], `login.html ${n}`);
  const dark = inner('  :root[data-theme="new-ui-dark"]');
  assert.ok(Object.keys(dark).length >= 8);
  for (const [n, v] of Object.entries(dark)) assert.strictEqual(v, TOKENS['new-ui-dark'][n], `login.html new-ui-dark ${n}`);
  for (const [, name] of style.matchAll(/var\((--[\w-]+)/g)) assert.ok(name in own, 'login.html uses ' + name);
  assert.deepStrictEqual(style.replace(/:root(\[[^\]]*\])? \{[\s\S]*?\n {2}\}/g, '').match(/#[0-9a-f]{3,8}\b|\brgba?\(/gi), null, 'no colour but its tokens');
  assert.match(html, /cb\.theme/, 'it reads the theme picked');
});

test('both Monaco themes have the editor colours Workbench relies on', () => {
  const t = u.monacoThemes();
  assert.deepStrictEqual(Object.keys(t), ['cb-dark', 'cb-material-darker']);
  for (const { monaco } of themes.LIST) assert.ok(t[monaco], monaco);
  const need = ['editor.background', 'editor.foreground', 'editorCursor.foreground', 'editorLineNumber.foreground', 'editorLineNumber.activeForeground',
    'editor.selectionBackground', 'editor.inactiveSelectionBackground', 'editor.lineHighlightBackground', 'editorIndentGuide.background1', 'editorIndentGuide.activeBackground1',
    'editorWhitespace.foreground', 'editorBracketMatch.background', 'editor.findMatchBackground', 'editor.findMatchHighlightBackground', 'editor.wordHighlightBackground',
    'editorHoverWidget.background', 'editorSuggestWidget.background', 'editorWidget.background', 'peekView.border', 'scrollbarSlider.background', 'editorInlayHint.background',
    ...Object.values(u.CHANGE_RULER).flatMap(id => [id, id + 'Reviewed'])];
  for (const [name, data] of Object.entries(t)) {
    assert.strictEqual(data.base, 'vs-dark');
    for (const k of need) assert.match(data.colors[k] || '', HEX, `${name} ${k}`);
    for (const [k, v] of Object.entries(data.colors)) assert.match(v, HEX, `${name} ${k}`);
    for (const r of data.rules) if (r.foreground) assert.match(r.foreground, /^[0-9A-F]{6}$/, `${name} ${r.token}`);
  }
  for (const k of Object.keys(u.THEME_COLORS)) assert.ok(k in u.MATERIAL_COLORS, 'cb-material-darker sets ' + k);
  assert.ok(contrast(u.MATERIAL_COLORS['editor.foreground'], u.MATERIAL_COLORS['editor.background']) >= 7);
  assert.ok(contrast('#' + u.MATERIAL.DEFAULT_LINE_COMMENT[0], u.MATERIAL_COLORS['editor.background']) >= 2.5, 'comments stay legible');
  // The editor matches the page: Material Darker's editor is app.css's --bg, its caret and current line the scheme's
  assert.strictEqual(u.MATERIAL_COLORS['editor.background'], TOKENS['material-darker']['--bg']);
  assert.strictEqual(u.THEME_COLORS['editor.background'], TOKENS['new-ui-dark']['--bg']);
  assert.deepStrictEqual([u.MATERIAL_COLORS['editorCursor.foreground'], u.MATERIAL_COLORS['editor.lineHighlightBackground'], u.MATERIAL_COLORS['editorLineNumber.foreground']],
    ['#FFCC00', '#181818', '#737373']);
  // G-22: the line numbers read at 3:1 on the editor and its current line, the caret's line brighter
  // still, and the page's --line-number (the git panel's patch) is the editor's
  for (const [name, c, page] of [['cb-dark', u.THEME_COLORS, 'new-ui-dark'], ['cb-material-darker', u.MATERIAL_COLORS, 'material-darker']]) {
    const no = c['editorLineNumber.foreground'], on = c['editorLineNumber.activeForeground'];
    for (const bg of [c['editor.background'], c['editor.lineHighlightBackground'].slice(0, 7)]) assert.ok(contrast(no, bg) >= 3, `${name}: line numbers on ${bg} are ${contrast(no, bg).toFixed(2)}`);
    assert.ok(contrast(on, c['editor.background']) > contrast(no, c['editor.background']), `${name}: the caret's line number is the brighter`);
    assert.strictEqual(TOKENS[page]['--line-number'], no, `${page}: --line-number is the editor's`);
  }
  assert.strictEqual(u.MATERIAL_COLORS[u.CHANGE_RULER.mod], TOKENS['material-darker']['--chg-mod'], 'the ruler marks the change bars\' colours');
  assert.strictEqual(u.THEME_COLORS[u.CHANGE_RULER.add + 'Reviewed'], TOKENS['new-ui-dark']['--chg-add'] + '66');
});

test('cb-material-darker colours tokens with the scheme\'s attributes', () => {
  const rules = u.materialRules();
  const by = new Map(rules.map(r => [r.token, r]));
  const is = (token, fg, style = '') => assert.deepStrictEqual([by.get(token).foreground, by.get(token).fontStyle], [fg, style], token);
  // every colour comes from the scheme's attributes
  const palette = new Set(Object.values(u.MATERIAL).map(a => a[0]));
  for (const r of rules) assert.ok(palette.has(r.foreground), `${r.token}: ${r.foreground}`);
  for (const t of u.SEM_TYPES) for (let m = 0; m < 1 << u.SEM_MODS.length; m++) assert.ok(by.has([t, ...u.SEM_MODS.filter((_, i) => m & (1 << i))].join('.')), t + ' ' + m);
  // DEFAULT_KEYWORD, DEFAULT_STRING, DEFAULT_NUMBER, the comments, the braces and operators
  is('keyword', 'C792EA', 'italic');
  is('string', 'C3E88D');
  is('number', 'F78C6C');
  is('comment', '616161', 'italic');
  is('comment.doc', '616161', 'italic');
  is('delimiter', '89DDFF');
  is('operator', '89DDFF');
  // gopls: GO_PACKAGE, GO_TYPE_REFERENCE and a declaration's DEFAULT_CLASS_NAME, functions and methods, parameters, constants, builtins
  is('namespace', 'FFCB6B');
  is('type', 'C3E88D');
  is('type.definition', 'FFCB6B');
  is('function', '82AAFF');
  is('method.definition', '82AAFF');
  is('parameter', 'F78C6C');
  is('variable', 'EEFFFF');
  is('property', 'EEFFFF');
  is('variable.readonly', 'F78C6C');
  is('variable.readonly.defaultLibrary', 'F78C6C');
  is('type.defaultLibrary', 'C3E88D');
  is('function.defaultLibrary', '82AAFF', 'italic');
  is('typeParameter', 'F78C6C');
  is('label', 'EEFFFF', 'italic');
  is('function.deprecated', '616161', 'strikethrough');
  is('variable.readonly.deprecated.definition', '616161', 'strikethrough');
  // the grammars: Go's builtins before gopls answers, TypeScript's types, JSON, YAML, Markdown, shell
  is('keyword.true.go', 'F78C6C');
  is('keyword.nil.go', 'F78C6C');
  is('keyword.float64.go', 'C3E88D');
  is('type.identifier', 'FFCB6B');
  is('string.key.json', 'C792EA');
  is('keyword.json', 'F78C6C', 'italic');
  is('type.yaml', 'F07178');
  is('string.yaml', '89DDFF');
  is('keyword.md', 'C3E88D');
  is('strong.md', 'F07178', 'bold');
  is('variable.md', 'C792EA', 'italic');
  is('variable.shell', 'F78C6C');
  is('metatag.shell', '616161', 'italic');
  is('predefined', '82AAFF', 'italic');
  // the grammars' type and variable rules come before the semantic ones of the same name
  assert.ok(rules.findIndex(r => r.token === 'type.identifier') < rules.findIndex(r => r.token === 'type'));
});

test('docs/frontend.md says what every colour token is for', () => {
  const md = fs.readFileSync(path.join(__dirname, '..', 'docs', 'frontend.md'), 'utf8');
  const section = md.slice(md.indexOf('\n## Theme'));
  for (const n of [...Object.keys(TOKENS['material-darker']), ...Object.keys(SHARED).filter(n => !/-font$/.test(n))]) assert.ok(section.includes('`' + n + '`'), n);
});

// storageOf is a localStorage stand-in holding kept as cb.* JSON entries.
const storageOf = kept => () => ({ getItem: k => (Object.prototype.hasOwnProperty.call(kept, k) ? JSON.stringify(kept[k]) : null) });

test('look reads the density, the text size and the selected style, each its default when unset or unknown', () => {
  const plain = { density: 'comfortable', textSize: 13, selectedStyle: 'hairline' };
  assert.deepStrictEqual(themes.look(storageOf({})), plain);
  assert.deepStrictEqual(themes.look(storageOf({ 'cb.ui.density': 'compact', 'cb.ui.textSize': 15, 'cb.ui.selectedStyle': 'raised' })), { density: 'compact', textSize: 15, selectedStyle: 'raised' });
  assert.deepStrictEqual(themes.look(storageOf({ 'cb.ui.density': 'roomy', 'cb.ui.textSize': 30, 'cb.ui.selectedStyle': 'orange' })), plain);
  assert.deepStrictEqual(themes.look(() => { throw new Error('blocked'); }), plain);
});

test('paint sets the theme, density and text size on the root before the first frame', () => {
  const props = {};
  const root = { dataset: {}, style: { setProperty: (k, v) => { props[k] = v; } } };
  themes.paint(root, storageOf({ 'cb.theme': 'new-ui-dark', 'cb.ui.density': 'compact', 'cb.ui.textSize': 12 }));
  assert.deepStrictEqual([root.dataset.theme, root.dataset.density, props['--ui-size']], ['new-ui-dark', 'compact', '12px']);
});

test('theme.js paints in <head>, before the stylesheets', () => {
  const index = web('index.html');
  assert.ok(index.indexOf('theme.js') < index.indexOf('look.css'), 'theme.js loads after look.css');
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'web', 'theme.js'), 'utf8'), /themes\.paint\(document\.documentElement/);
});
