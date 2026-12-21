// The colour rule (docs/frontend.md › Colour): the app is neutral, and colour only says one of six
// meanings, each one token. These tests fail on a raw colour in web/*.css or web/*.js outside the
// token blocks (app.css's themes, shell.css's :root) and the allowlist below, and on a meaning with
// more or fewer than one token. Run with: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const WEB = path.join(__dirname, '..', 'web');

// MEANINGS are the six colours, each one token in shell.css
const MEANINGS = ['--you', '--work', '--done', '--fail', '--wait', '--idle'];
// TOKEN_FILES hold the token blocks: their :root rules may give a custom property a raw colour
const TOKEN_FILES = ['app.css', 'shell.css'];
// ALLOWED are the scripts whose colours an outside library takes only as hex, by what they colour:
// the families that keep their own hues (syntax highlighting, the terminal's ANSI palette)
const ALLOWED = {
  'editorutil.js': 'Monaco: the syntax colours and its chrome, which mirrors the theme tokens',
  'theme.js': "xterm: the terminal's ANSI palette",
};
// FAMILIES are the tokens that keep a colour of their own though it is no meaning: diff add and
// remove, syntax, and the colours a user picks for a group
const FAMILIES = /^--(chg-|diff-|patch-|hunk-bg$|test-bg$|old-code-|blame-unc$|ignored-text$|code$|code-inline$|grp-)/;
// RETIRED tokens were second tokens for a meaning, aliases for one round (r14) and gone since r15
const RETIRED = ['--ok', '--ok-text', '--info', '--info-text', '--info-soft', '--err', '--err-soft', '--err-text', '--err-detail',
  '--err-bg', '--err-border', '--danger', '--danger-hover', '--others'];

// A surface (a tile, row, panel, banner, card, button) is never filled with a meaning: only a MARK
// (a dot, pip, badge, bar, tick, count, a pseudo-element's line) is, and the text-sized CHIPS and the
// few filled actions below, each part of a selector named by what it is
const MARK = /(?:dot|pip|badge|tick|mark|seg|disc|live|chip|pill|count|-n\b|bar\b)/;
// an <i> or <b> is a mark the sheets draw: a segment, a bar's fill, a legend's swatch
const MARK_EL = /^[ib](?![\w-])/;
const CHIPS = [
  // text-sized chips: a status word or a count with a faint wash
  /\.(?:af-qv|eg-tab-agent|bf-rev|bf-devenv|ep-status|pr-st|ev-status|wn-rneeds|pa-num|pa-cell|q-lock|q-state|q-flag|rw-st|cb-cm-t-you|cb-cm-sev-blocking|pb-verdict|hp-pass|px-tag|tq-devenv)\b/,
  // marks by another name: a pin, a session's disc, a bar's fill, a dot or a glyph, a tick box, chart series
  /\.(?:af-pin|bf-sess|envs-left|wsj-cd|rail-fold-asks|wn-sneed|rb-ci|st|td-check|fx-sub|fx-q|a-you|a-agent)\b/, /\.ep-bar > span$/, /\.fx-edge\S* circle$/,
  // the one filled orange action of a view (a dialog's action, an ask's .bp), and a remove ✕ as small as a dot
  /^\.bp$/, /\.btn\[data-wm="action"\]/, /^\.attach-x:hover$/,
];
const FILL_PROP = /^(?:background(?:-color|-image)?|fill)$/;

const NAMED = ['white', 'black', 'red', 'green', 'blue', 'yellow', 'orange', 'gray', 'grey', 'silver', 'purple', 'pink', 'gold', 'teal',
  'cyan', 'magenta', 'navy', 'maroon', 'lime', 'olive', 'aqua', 'brown', 'violet', 'indigo', 'crimson', 'coral', 'salmon', 'tomato', 'khaki'];
const HEX = /(?<![\w&#-])#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})(?![\w-])/g;
const FN = /\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\(/g;
const NAMED_RE = new RegExp(`(?<![\\w-])(?:${NAMED.join('|')})(?![\\w-])`, 'g');
const COLOUR_PROP = /^(?:--[\w-]+|color|background(?:-color|-image)?|border(?:-[\w-]+)?|outline(?:-color)?|fill|stroke|(?:box|text)-shadow|caret-color|accent-color|column-rule(?:-color)?|text-decoration(?:-color)?|scrollbar-color|stop-color|flood-color|lighting-color)$/;

// blank keeps a text's lines and columns but empties the spans picked
const blank = (s, re) => s.replace(re, m => m.replace(/[^\n]/g, ' '));

// cssDecls lists a sheet's declarations with the selector of the rule each is in, comments and url()s left out
function cssDecls(src) {
  const s = blank(blank(src, /\/\*[\s\S]*?\*\//g), /url\((?:"[^"]*"|'[^']*'|[^)]*)\)/g);
  const out = [], stack = [];
  let buf = '', start = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '{') { stack.push(buf.trim()); buf = ''; start = i + 1; } else if (c === '}' || c === ';') {
      const d = buf.trim();
      if (d && stack.length) {
        const colon = d.indexOf(':');
        if (colon > 0) out.push({ sel: stack[stack.length - 1], prop: d.slice(0, colon).trim(), value: d.slice(colon + 1), line: s.slice(0, start).split('\n').length + buf.slice(0, buf.length - buf.trimStart().length).split('\n').length - 1 });
      }
      if (c === '}') stack.pop();
      buf = ''; start = i + 1;
    } else buf += c;
  }
  return out;
}

const isRoot = sel => sel.split(',').every(p => /^\s*:root(?:\[[^\]]*\])*\s*$/.test(p));

function cssRaw(file, src) {
  const found = [];
  for (const d of cssDecls(src)) {
    if (TOKEN_FILES.includes(file) && d.prop.startsWith('--') && isRoot(d.sel)) continue;
    const hits = [...d.value.matchAll(HEX), ...d.value.matchAll(FN)].map(m => m[0]);
    if (COLOUR_PROP.test(d.prop)) hits.push(...[...d.value.matchAll(NAMED_RE)].map(m => m[0]));
    for (const h of hits) found.push(`${file}:${d.line} ${d.prop}: ${h}`);
  }
  return found;
}

// jsCode blanks a script's comments, keeping strings, template literals and regex literals
function jsCode(src) {
  let out = '', i = 0, prev = '';
  while (i < src.length) {
    const c = src[i], n = src[i + 1];
    if (c === '/' && n === '/') { const e = src.indexOf('\n', i); const end = e < 0 ? src.length : e; out += ' '.repeat(end - i); i = end; continue; }
    if (c === '/' && n === '*') { const end = src.indexOf('*/', i + 2) + 2 || src.length; out += src.slice(i, end).replace(/[^\n]/g, ' '); i = end; continue; }
    if (c === '"' || c === "'" || c === '`') {
      let j = i + 1;
      while (j < src.length && src[j] !== c) j += src[j] === '\\' ? 2 : 1;
      out += src.slice(i, j + 1); i = j + 1; prev = c; continue;
    }
    if (c === '/' && /[(,=:[!&|?{};+\-*%<>~^]|^$/.test(prev)) {
      let j = i + 1, cls = false;
      while (j < src.length && (cls || src[j] !== '/') && src[j] !== '\n') { if (src[j] === '\\') j++; else if (src[j] === '[') cls = true; else if (src[j] === ']') cls = false; j++; }
      out += ' '.repeat(j + 1 - i); i = j + 1; prev = ')'; continue;
    }
    out += c; if (!/\s/.test(c)) prev = c; i++;
  }
  return out;
}

function jsRaw(file, src) {
  const found = [];
  jsCode(src).split('\n').forEach((line, k) => {
    for (const m of line.matchAll(HEX)) {
      // a short hex is a colour where a value goes ("#fff", :#fff, =#fff, (#fff), not an issue's number
      if (m[0].length <= 5 && !/[:=(,'"`]\s*$/.test(line.slice(0, m.index))) continue;
      found.push(`${file}:${k + 1} ${m[0]}`);
    }
    for (const m of line.matchAll(FN)) found.push(`${file}:${k + 1} ${m[0]}`);
    for (const m of line.matchAll(new RegExp(`(?:color|background|fill|stroke|border[\\w-]*)\\s*[:=]\\s*['"\`]?(${NAMED.join('|')})(?![\\w-])`, 'g'))) found.push(`${file}:${k + 1} ${m[1]}`);
  });
  return found;
}

// meaningTokens are the meanings and every token read from one (its forms, a sheet's local --tone),
// the families aside
function meaningTokens(defs) {
  const set = new Set(MEANINGS);
  for (let grew = true; grew;) {
    grew = false;
    for (const d of defs) if (!set.has(d.prop) && !FAMILIES.test(d.prop) && [...set].some(t => reads(d.value, t))) { set.add(d.prop); grew = true; }
  }
  return set;
}
const reads = (value, token) => new RegExp(`var\\(${token}(?![\\w-])`).test(value);

// selectorParts splits a selector list at its top-level commas, an :is()'s list kept whole
function selectorParts(sel) {
  const parts = [];
  let depth = 0, cur = '';
  for (const c of sel) {
    if (c === ',' && depth === 0) { parts.push(cur.trim()); cur = ''; continue; }
    if (c === '(') depth++; else if (c === ')') depth--;
    cur += c;
  }
  return [...parts, cur.trim()];
}

// meaningFills lists the rules that fill a surface with a meaning: a background or fill read from
// one, on a selector part that is no mark, chip or filled action
function meaningFills(file, src, tokens) {
  const found = [];
  for (const d of cssDecls(src)) {
    if (!FILL_PROP.test(d.prop) || ![...tokens].some(t => reads(d.value, t))) continue;
    const surfaces = selectorParts(d.sel).filter(p => {
      if (/::?(?:before|after|highlight)\b/.test(p)) return false;
      const last = p.split(/\s*[>+~]\s*|\s+/).pop();
      return !MARK.test(last) && !MARK_EL.test(last) && !CHIPS.some(re => re.test(p));
    });
    if (surfaces.length) found.push(`${file}:${d.line} ${surfaces.join(', ')} { ${d.prop}: ${d.value.trim()} }`);
  }
  return found;
}

const sheets = () => fs.readdirSync(WEB).filter(f => f.endsWith('.css')).sort();
const scripts = () => fs.readdirSync(WEB).filter(f => f.endsWith('.js')).sort();
const read = f => fs.readFileSync(path.join(WEB, f), 'utf8');

const chroma = hex => {
  const h = hex.slice(1), x = h.length <= 4 ? [...h.slice(0, 3)].map(c => c + c) : [h.slice(0, 2), h.slice(2, 4), h.slice(4, 6)];
  const v = x.map(p => parseInt(p, 16));
  return Math.max(...v) - Math.min(...v);
};

test('finds the raw colours a sheet and a script hold, and only those', () => {
  for (const [file, src, want] of [
    ['x.css', '.a { color: #FF9800; border: 1px solid rgba(255, 255, 255, .1); }', ['x.css:1 color: #FF9800', 'x.css:1 border: rgba(']],
    ['x.css', '.a { color: var(--you); background: color-mix(in srgb, var(--overlay) 6%, transparent); }', []],
    ['x.css', '/* orange: #FF9800 */ .a { color: white; } .b { content: "red"; }', ['x.css:1 color: white']],
    ['x.css', '.a { mask: url("data:image/svg+xml,%3Csvg fill=\'#000\'%3E") center; }', []],
    ['x.css', ':root { --x: #123456; }', ['x.css:1 --x: #123456']],
    ['shell.css', ':root { --x: #123456; } .a { --y: #654321; }', ['shell.css:1 --y: #654321']],
    ['app.css', '@media (prefers-contrast: more) { :root, :root[data-theme="a"] { --x: #123456; } }', []],
  ]) assert.deepStrictEqual(cssRaw(file, src), want, src);
  for (const [src, want] of [
    ["const a = '<path stroke=\"#AFB1B3\"/>';", ['x.js:1 #AFB1B3']],
    ["el.style.background = 'rgba(0, 0, 0, .5)';", ['x.js:1 rgba(']],
    ["// a comment: #FF9800 and rgb(1, 2, 3)\nconst t = 'api #252';", []],
    ["const re = /#[0-9a-f]{6}/i; const c = '#fff';", ["x.js:1 #fff"]],
    ["const s = `<i style=\"background:var(--you)\"></i>`;", []],
    ["x.style.color = 'red';", ['x.js:1 red']],
  ]) assert.deepStrictEqual(jsRaw('x.js', src), want, src);
});

test('no sheet or script holds a raw colour outside the token blocks and the allowlist', () => {
  const found = [];
  for (const f of sheets()) found.push(...cssRaw(f, read(f)));
  for (const f of scripts()) if (!ALLOWED[f]) found.push(...jsRaw(f, read(f)));
  assert.deepStrictEqual(found, []);
});

test('each meaning is one token, shell.css its only home, and no other token holds a colour of its own', () => {
  const defs = [];
  for (const f of sheets()) for (const d of cssDecls(read(f))) if (d.prop.startsWith('--')) defs.push({ file: f, ...d });
  for (const m of MEANINGS) {
    const own = defs.filter(d => d.prop === m);
    assert.deepStrictEqual(own.map(d => [d.file, (d.value.match(HEX) || []).length]), [['shell.css', 1]], m);
  }
  const coloured = defs.filter(d => !MEANINGS.includes(d.prop) && !FAMILIES.test(d.prop) && (d.value.match(HEX) || []).some(h => chroma(h) >= 40));
  assert.deepStrictEqual(coloured.map(d => `${d.file}:${d.line} ${d.prop}:${d.value}`), []);
});

test('a retired token is gone: nothing defines it or reads it', () => {
  const found = [];
  for (const f of [...sheets(), ...scripts()]) {
    const src = read(f);
    if (f.endsWith('.css')) for (const d of cssDecls(src)) if (RETIRED.includes(d.prop)) found.push(`${f}:${d.line} defines ${d.prop}`);
    for (const t of RETIRED) for (const m of src.matchAll(new RegExp(`var\\(${t}(?![\\w-])`, 'g'))) found.push(`${f}:${src.slice(0, m.index).split('\n').length} reads ${t}`);
  }
  assert.deepStrictEqual(found, []);
});

test('finds a surface a meaning fills, and lets a mark, a chip and the filled action be', () => {
  const tokens = meaningTokens(cssDecls(':root { --x: var(--you); --y: var(--g-2a); }'));
  for (const [src, want] of [
    ['.row { background: color-mix(in srgb, var(--you) 8%, transparent); }', ['x.css:1 .row { background: color-mix(in srgb, var(--you) 8%, transparent) }']],
    ['.tile { --tone: var(--work); background: color-mix(in srgb, var(--tone) 13%, var(--g-1b)); }', ['x.css:1 .tile { background: color-mix(in srgb, var(--tone) 13%, var(--g-1b)) }']],
    ['.panel { background: var(--x); } .card { background: var(--y); }', ['x.css:1 .panel { background: var(--x) }']],
    ['.ws-dot, .tab .tab-badge { background: var(--you); } .lane-head::after { background: var(--fail); }', []],
    ['.q-lock { background: color-mix(in srgb, var(--work) 16%, transparent); } .bp { background: var(--you); }', []],
    ['.a .b, .a .b-dot { background: var(--done); }', ['x.css:1 .a .b { background: var(--done) }']],
    ['.bar-x > i[data-tone="you"], .pa-g b { background: var(--you); }', []],
    ['.row { color: var(--you); border-left: 2px solid var(--you); }', []],
    ['.q-x:is([data-a], [data-b]), .tq-devenv:is([data-a], [data-b]) { background: var(--wait); }', ['x.css:1 .q-x:is([data-a], [data-b]) { background: var(--wait) }']],
  ]) {
    const local = new Set([...tokens, ...meaningTokens(cssDecls(src))]);
    assert.deepStrictEqual(meaningFills('x.css', src, local), want, src);
  }
});

test('no sheet fills a surface with a meaning', () => {
  const defs = sheets().flatMap(f => cssDecls(read(f)));
  const tokens = meaningTokens(defs);
  assert.deepStrictEqual(sheets().flatMap(f => meaningFills(f, read(f), tokens)), []);
});
