// The one menu (docs/frontend.md › Menus): every menu and context menu in web/ is CB.menu's
// (ctxmenu.js), app.js's showMenu its adapter into #menu. These tests fail on a menu or a menu row
// built anywhere else (its classes, its roles, html written into #menu, a menu of a file's own) and
// on a showMenu or hideMenu that draws rows itself, and they test the lint on a table of examples.
// The browser half (test/browser/shellcases.js, r16) checks the rows' layout and that a long label
// or description never runs past the menu or the window at 1280. Run with: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const WEB = path.join(__dirname, '..', 'web');

// COMPONENT is the one file that draws menus
const COMPONENT = 'ctxmenu.js';
// NOT_MENUS are lists that wear a menu's role but are no menu, by what they are
const NOT_MENUS = {};
// HOST is the element showMenu's menu shows in: index.html's empty #menu
const HOST = '<div id="menu" class="menu hidden"></div>';

// BUILDS are the ways a file draws a menu or a menu row for itself, each by what it catches
const BUILDS = [
  ['a menu box', /class(?:Name)?\s*=\s*["'`](?:[^"'`]*\s)?(?:menu|cb-menu)(?=[\s"'`])/],
  ['a menu row', /class(?:Name)?\s*=\s*["'`](?:[^"'`]*\s)?(?:mi|cb-mi)(?=[\s"'`])/],
  ['a menu row added', /classList\.(?:add|toggle)\(\s*["'`](?:mi|cb-mi|menu|cb-menu)["'`]/],
  ['a menu role', /role(?:=|["'`],\s*)["'`]?(?:menu|menuitem|menuitemcheckbox|menuitemradio)\b/],
  ['html into #menu', /(?:getElementById\(\s*["'`]menu["'`]\s*\)|\$\(\s*["'`]#menu["'`]\s*\)|querySelector\(\s*["'`]#menu["'`]\s*\))\s*\.(?:innerHTML|outerHTML|insertAdjacentHTML|append|appendChild)\b/],
  ['a fallback menu', /\bcb-gm\b|fallbackMenu/],
];

// builds lists what src draws of a menu, [what, line] for each
function builds(src) {
  const out = [];
  src.split('\n').forEach((line, i) => {
    for (const [what, re] of BUILDS) if (re.test(line)) out.push([what, i + 1]);
  });
  return out;
}

// bodyOf is the text of the top-level function or const arrow named name in src, to its closing line
function bodyOf(src, name) {
  const start = src.search(new RegExp(`^(?:function ${name}\\b|const ${name} = )`, 'm'));
  if (start < 0) return '';
  const end = src.indexOf('\n}', start), arrowEnd = src.indexOf('\n};', start);
  return src.slice(start, Math.min(...[end, arrowEnd].filter(n => n > 0)) + 2);
}

test('the lint finds a menu drawn outside the component, and passes what only uses it', () => {
  const rows = [
    // [source line, what it finds]
    ['el.className = \'menu cb-menu\';', ['a menu box']],
    ['return `<div class="mi" data-i="1">x</div>`;', ['a menu row']],
    ['row.classList.add(\'mi\');', ['a menu row added']],
    ['card.setAttribute(\'role\', \'menu\');', ['a menu role']],
    ['`<button role="menuitem">`', ['a menu role']],
    ['document.getElementById(\'menu\').innerHTML = rows;', ['html into #menu']],
    ['$(\'#menu\').appendChild(row);', ['html into #menu']],
    ['return fallbackMenu(x, y, items);', ['a fallback menu']],
    ['CB.menu.openAt(anchor, items, { order });', []],
    ['showMenu(b, [{ html: \'<span class="mcheck"></span><span>Close</span>\', action }]);', []],
    ['const m = document.getElementById(\'menu\'); return !m.classList.contains(\'hidden\');', []],
    ['`<button class="pane-act" data-act="menu" aria-haspopup="menu">`', []],
    ['`<span class="mini">`', []],
  ];
  for (const [line, want] of rows) assert.deepStrictEqual(builds(line).map(b => b[0]), want, line);
});

test('no file but ctxmenu.js draws a menu or a menu row', () => {
  const found = [];
  for (const f of fs.readdirSync(WEB).filter(f => /\.(?:js|html)$/.test(f) && f !== COMPONENT && !NOT_MENUS[f])) {
    let src = fs.readFileSync(path.join(WEB, f), 'utf8');
    if (f === 'index.html') src = src.replace(HOST, '');
    for (const [what, line] of builds(src)) found.push(`${f}:${line} ${what}`);
  }
  assert.deepStrictEqual(found, []);
});

test('the hover cards that wear a menu\'s role are still in the page, each with its reason', () => {
  for (const [f, why] of Object.entries(NOT_MENUS)) {
    assert.ok(fs.existsSync(path.join(WEB, f)), `${f} is gone: drop it from NOT_MENUS`);
    assert.ok(builds(fs.readFileSync(path.join(WEB, f), 'utf8')).some(b => b[0] === 'a menu role'), `${f} no longer wears a menu's role: drop it from NOT_MENUS`);
    assert.ok(why.length > 20);
  }
});

test('app.js\'s showMenu and hideMenu draw nothing: they hand the menu to CB.menu', () => {
  const app = fs.readFileSync(path.join(WEB, 'app.js'), 'utf8');
  const show = bodyOf(app, 'showMenu'), hide = bodyOf(app, 'hideMenu');
  assert.ok(show && hide, 'showMenu and hideMenu are in app.js');
  assert.match(show, /CB\.menu\.show\(/);
  assert.match(hide, /CB\.menu\.close\(/);
  for (const body of [show, hide]) assert.doesNotMatch(body, /innerHTML|createElement|placeMenu|\.mi\b/);
  assert.doesNotMatch(app, /^function placeMenu\b/m, 'placement is the component\'s');
});

test('the component is the one that defines the menu\'s rows and its styles', () => {
  const src = fs.readFileSync(path.join(WEB, COMPONENT), 'utf8');
  for (const part of ['cb-mic', 'cb-mtext', 'cb-mlabel', 'cb-mdesc', 'cb-mhint', 'cb-mkbd', 'cb-marrow']) assert.ok(src.includes(`class="${part}`) || src.includes(`"${part}`) || src.includes(`.${part}`), part);
  const sheets = fs.readdirSync(WEB).filter(f => f.endsWith('.css'));
  const elsewhere = sheets.filter(f => /\.cb-m(?:ic|text|label|desc|hint|kbd|arrow)\b/.test(fs.readFileSync(path.join(WEB, f), 'utf8')));
  assert.deepStrictEqual(elsewhere, [], 'no stylesheet restyles the rows: one look');
});

// ---- sentence case (Z7-14): a menu row's label capitalises its first word and proper names only,
// "Close other tabs", never "Close Other Tabs". The lint reads the labels the source writes: a
// label: literal, a menu row's html text (<span>…</span> after the check column) and the text of
// dock.js's row(icon, text) and dashboard.js's mi(mark, text). Interpolations are left out.

// NAMES may keep their capital anywhere in a label: products, the app's own named views and layouts
const NAMES = new Set(['GitHub', 'Git', 'Claude', 'Code', 'Codex', 'Jira', 'Slack', 'Google', 'Workbench', 'Home', 'Board', 'Review', 'Project', 'Comments', 'Rounds',
  'Changes', 'Research', 'Queue', 'Today', 'Stacks', 'JetBrains', 'VS', 'Remote', 'Control', 'Rail', 'Tree', 'Markdown', 'Monaco', 'Finder', 'Terminal.app', 'Mac', 'Windows', 'Linux', 'Chrome', 'I']);
// LABEL_RES find a label's text in a line of source
const LABEL_RES = [
  /\blabel:\s*'((?:\\.|[^'\\])*)'/g,
  /\blabel:\s*"((?:\\.|[^"\\])*)"/g,
  /\blabel:\s*`((?:\\.|[^`\\])*)`/g,
  /<span class="mcheck"><\/span><span>([^<]*)<\/span>/g,
  /\brow\([^,]*,\s*'((?:\\.|[^'\\])*)'\)/g,
  /\bmi\('[^']*',\s*'((?:\\.|[^'\\])*)'\)/g,
  // either side of a label chosen by a condition: label: x ? 'Fold all' : 'Unfold all'
  /\blabel:[^,\n'"`]*\?\s*'((?:\\.|[^'\\])*)'/g,
  /\blabel:[^,\n'"`]*\?\s*'(?:\\.|[^'\\])*'\s*:\s*'((?:\\.|[^'\\])*)'/g,
];

// titleWords are the words of a label capitalised past its start: each part a " · " or ": " starts
// begins a phrase of its own; all-capital words (PR, CSV) and names are fine.
function titleWords(label) {
  const text = String(label).replace(/\$\{[^}]*\}/g, ' ');
  const out = [];
  for (const part of text.split(/\s+·\s+|:\s+|\s+—\s+|\s+▸\s+/)) {
    const words = part.match(/[A-Za-z][A-Za-z.'’-]*/g) || [];
    for (const w of words.slice(1)) if (/^[A-Z]/.test(w) && !/^[A-Z0-9.-]+s?$/.test(w) && !NAMES.has(w.replace(/[.’']s?$/, ''))) out.push(w);
  }
  return out;
}

// menuLabels lists the labels src writes, [label, line]
function menuLabels(src) {
  const out = [];
  src.split('\n').forEach((line, i) => {
    for (const re of LABEL_RES) for (const m of line.matchAll(re)) out.push([m[1], i + 1]);
  });
  return out;
}

test('the sentence case lint flags a capital past a label\'s start, and passes names, acronyms and new phrases', () => {
  const rows = [
    // [label, the words it flags]
    ['Close Other Tabs', ['Other', 'Tabs']],
    ['Close other tabs', []],
    ['Copy GitHub link', []],
    ['Approve & open draft PRs…', []],
    ['Attach terminal · Resume session', []],
    ['Move to ${slot}', []],
    ['Send Now', ['Now']],
    ['Keep on Review board', []],
    ['Custom Model…', ['Model']],
    ['Export as CSV', []],
  ];
  for (const [label, want] of rows) assert.deepStrictEqual(titleWords(label), want, label);
  assert.deepStrictEqual(menuLabels(`items.push({ label: 'Split Right', action }); x.html = '<span class="mcheck"></span><span>Clear History</span>';`).map(l => l[0]), ['Split Right', 'Clear History']);
  assert.deepStrictEqual(menuLabels("row(SLOT_ICONS[t.slot], 'Layout For This')").map(l => l[0]), ['Layout For This']);
});

test('every label in web/ is in sentence case', () => {
  const found = [];
  for (const f of fs.readdirSync(WEB).filter(n => n.endsWith('.js') && !n.endsWith('.test.js'))) {
    for (const [label, line] of menuLabels(fs.readFileSync(path.join(WEB, f), 'utf8'))) {
      const bad = titleWords(label);
      if (bad.length) found.push(`${f}:${line} "${label}" (${bad.join(', ')})`);
    }
  }
  assert.deepStrictEqual(found, []);
});
