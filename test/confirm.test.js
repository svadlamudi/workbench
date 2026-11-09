// Tests that every question the page asks before an action goes to its own confirmation dialog
// (web/confirm.js, CB.confirm): no script of web/, confirm.js among them, calls the browser's
// confirm(), alert() or prompt(), in its code or in an inline handler of the HTML its strings hold,
// their mentions in comments and strings and the methods and functions so named aside; and that
// index.html loads confirm.js after app.js and before the scripts that add key listeners as they
// load, so that its listener runs before theirs. test/browser/confirm.html tests the dialog itself.
// Run with: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const webDir = path.join(__dirname, '..', 'web');
const web = f => fs.readFileSync(path.join(webDir, f), 'utf8');
const SCRIPTS = fs.readdirSync(webDir).filter(f => f.endsWith('.js'));

// REGEX_AFTER is what a / that starts a regular expression follows: an operator, an opening bracket or
// a keyword, or nothing; after anything else it divides.
const REGEX_AFTER = /^(?:[(,=:[!&|?{};+\-*%<>~^]|return|typeof|case|do|else|in|of|new|delete|void|throw|instanceof|yield|await|)$/;

// scan reads src as code: code is src with its comments and the text of its strings, template
// literals and regular expressions blanked out, each character a space and its line breaks kept, so
// that what is left is code, a template literal's ${…} too; texts are where the text of its strings
// and template literals was, [from, to) each.
function scan(src) {
  const out = src.split(''), texts = [];
  const blank = (from, to) => { for (let i = from; i < to && i < out.length; i++) if (out[i] !== '\n') out[i] = ' '; };
  const text = (from, to) => { texts.push([from, Math.min(to, src.length)]); blank(from, to); };
  const templates = []; // the brace depth at each ${ of a template literal being read
  let depth = 0, prev = '', i = 0;
  while (i < src.length) {
    const c = src[i], d = src[i + 1];
    if (c === '/' && d === '/') { const e = src.indexOf('\n', i), end = e < 0 ? src.length : e; blank(i, end); i = end; continue; }
    if (c === '/' && d === '*') { const e = src.indexOf('*/', i + 2), end = e < 0 ? src.length : e + 2; blank(i, end); i = end; continue; }
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < src.length && src[j] !== c && src[j] !== '\n') j += src[j] === '\\' ? 2 : 1;
      text(i + 1, j);
      i = j + 1;
      prev = 'string';
      continue;
    }
    if (c === '`' || (c === '}' && templates.length && depth === templates[templates.length - 1])) {
      if (c === '}') templates.pop();
      let j = i + 1;
      while (j < src.length && src[j] !== '`' && !(src[j] === '$' && src[j + 1] === '{')) j += src[j] === '\\' ? 2 : 1;
      text(i + 1, j);
      if (src[j] === '$') { templates.push(depth); i = j + 2; prev = '{'; continue; }
      i = j + 1;
      prev = 'string';
      continue;
    }
    if (c === '/' && REGEX_AFTER.test(prev)) {
      let j = i + 1, inClass = false;
      while (j < src.length && src[j] !== '\n' && (inClass || src[j] !== '/')) {
        if (src[j] === '\\') j++;
        else if (src[j] === '[') inClass = true;
        else if (src[j] === ']') inClass = false;
        j++;
      }
      blank(i + 1, j);
      i = j + 1;
      prev = 'regex';
      continue;
    }
    if (/\s/.test(c)) { i++; continue; }
    if (/[\w$]/.test(c)) {
      let j = i;
      while (j < src.length && /[\w$]/.test(src[j])) j++;
      prev = src.slice(i, j);
      i = j;
      continue;
    }
    if (c === '{') depth++;
    else if (c === '}') depth--;
    prev = c;
    i++;
  }
  return { code: out.join(''), texts };
}

// NAME is a name of the browser's dialogs; WINDOW the window by its names, top and parent among them.
const NAME = /^(?:confirm|alert|prompt)$/;
const WINDOW = String.raw`(?:window|self|globalThis|top|parent)`;
// CALL is a call in code of the browser's confirm, alert or prompt, optional (confirm?.()) or not: by
// its name alone or on the window, as a member (window.confirm, top?.alert) or by its name's string
// (window['prompt'], the string blanked: its name in group 3, read from the source), never a method
// of something else (CB.confirm, a session's prompt, this.#alert).
const CALL = new RegExp(String.raw`(?<![\w$.#])(?:${WINDOW}\s*\??\.\s*)*(?:(confirm|alert|prompt)|${WINDOW}\s*(?:\?\.\s*)?\[\s*(['"\x60])(\s*)\2\s*\])\s*(?:\?\.\s*)?\(`, 'gd');
// HANDLER is an inline event handler in HTML a string holds, its code quoted (in group 2, its quotes
// escaped or not, up to the string's end when a ${…} cuts it) or bare (group 3):
// '<button onclick="return confirm(\'Sure?\')">'.
const HANDLER = /\bon[a-z]+\s*=\s*\\?(?:(["'])([\s\S]*?)(?:\\?\1|$)|([^\s"'>]+))/gi;

// defines reports whether what reads as a call, its ( at code[open], defines a method or a function
// of that name instead, its parameters followed by its body: { prompt(t) { … } }, function confirm(x) {.
function defines(code, open) {
  let i = open, depth = 0;
  for (; i < code.length; i++) {
    if (code[i] === '(') depth++;
    else if (code[i] === ')' && --depth === 0) break;
  }
  const body = /\s*\{/y;
  body.lastIndex = i + 1;
  return body.test(code);
}

// callsIn lists where src calls the browser's dialogs, [index, name] each, in its code and in the
// inline handlers of the HTML its strings and template literals hold.
function callsIn(src) {
  const { code, texts } = scan(src), found = [];
  for (const m of code.matchAll(CALL)) {
    const name = m[1] || src.slice(...m.indices[3]);
    if (NAME.test(name) && !defines(code, m.index + m[0].length - 1)) found.push([m.index, name]);
  }
  for (const [from, to] of texts) {
    for (const h of src.slice(from, to).matchAll(HANDLER)) {
      for (const [, name] of callsIn((h[2] ?? h[3]).replace(/\\(.)/g, '$1'))) found.push([from + h.index, name]);
    }
  }
  return found.sort((a, b) => a[0] - b[0]);
}

// calls lists the browser's dialogs src calls, as "<line>: <name>".
function calls(src) {
  return callsIn(src).map(([at, name]) => `${src.slice(0, at).split('\n').length}: ${name}`);
}

test('no script of the page calls the browser\'s confirm, alert or prompt: its questions go to CB.confirm', () => {
  assert.ok(SCRIPTS.includes('confirm.js'), 'confirm.js is held to it too');
  const found = SCRIPTS.flatMap(f => calls(web(f)).map(at => `web/${f}:${at}`));
  assert.deepStrictEqual(found, [], 'ask with CB.confirm({title, text, ok, cancel, danger}) (web/confirm.js) instead');
});

test('the guard finds the browser\'s dialogs called, and nothing else', () => {
  const cases = [
    ["if (!confirm('Delete it?')) return;", ['1: confirm']],
    ['window.confirm(q); self.alert(x);\nglobalThis . prompt ("y")', ['1: confirm', '1: alert', '2: prompt']],
    ['const t = `${n} left: ${confirm(`Go on with ${n}?`) ? 1 : 0}`;', ['1: confirm']],
    ['a = b / 2; alert(a / c)', ['1: alert']],
    ["if (confirm?.('Delete?')) go(); window?.alert?.(1);", ['1: confirm', '1: alert']],
    ["if (window['confirm']('Delete?')) go();\nself[\"alert\"](1); globalThis?.[`prompt`]('Name?');", ['1: confirm', '2: alert', '2: prompt']],
    ["top.confirm('Delete?'); parent.alert(1); window.top.prompt('Name?');", ['1: confirm', '1: alert', '1: prompt']],
    ["el.innerHTML = '<button onclick=\"return confirm(\\'Delete?\\')\">x</button>';", ['1: confirm']],
    ['m.innerHTML = `<a href="#" onclick="if (!confirm(\'Go to ${n}?\')) return false">${n}</a>`;\nb.innerHTML = "<i onmouseover=alert(1)>";', ['1: confirm', '2: alert']],
    ["x.innerHTML = '<input onchange=\"window[\\'prompt\\'](1)\">';", ['1: prompt']],
    ['await CB.confirm({ title: "x" }); CB.confirm.showing(); s.prompt(t); confirmClose(p); ask.confirm (1); this.#alert(2); x?.confirm(3)', []],
    ["// confirm('in a comment')\n/* alert(1)\n prompt(2) */ x();", []],
    ["const s = 'confirm(1)', u = \"alert(2)\", v = `prompt(3) ${'confirm(4)'}`;", []],
    ['const re = /confirm\\(|"/g; f(/alert\\(/, 1);', []],
    ["return `${who} is not at its prompt (Claude may be busy)`;", []],
    ['x = { a: `${{ b: 1 }.b}` }; confirm(x);', ['1: confirm']],
    ["const o = { prompt(t) { return t; }, async alert(m) { return m; }, get confirm() { return 1; } };", []],
    ['class Q { confirm(x) {\n  return x;\n} static alert() {} #prompt() {} }\nfunction confirm(x)\n{ return x; }', []],
    ["window['open'](u); self['confirmed'](1); top.prompts(2);", []],
    ["el.innerHTML = '<button onclick=\"go()\">confirm(it)</button><input placeholder=\"alert(1)\">';", []],
  ];
  for (const [src, want] of cases) assert.deepStrictEqual(calls(src), want, src);
});

test('index.html loads confirm.js after app.js, and before the scripts that add key listeners as they load', () => {
  const html = web('index.html'), at = s => html.indexOf(`<script src="${s}"></script>`);
  assert.ok(at('confirm.js') > at('app.js'), 'app.js creates window.CB first');
  for (const s of ['attach.js', 'ctxmenu.js', 'dashboard.js']) assert.ok(at('confirm.js') < at(s), s);
});
