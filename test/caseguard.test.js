// Sentence case (Z4-10, Z6-16): every label of the palette, a menu, a dialog's title, a button and
// the empty editor's hints is written as a sentence, its first word capitalised and the rest not, but
// for the proper nouns and the names of the app's own places (PROPER). These tests read web/ for the
// places a label is written (SHAPES) and fail on one with a second capitalised word that is no proper
// noun; and they test the rule and the shapes on tables of examples. Run with: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const WEB = path.join(__dirname, '..', 'web');

// PROPER are the names that keep their capitals inside a label: products, services, models, keys,
// and the places of the app a label sends to (the Review board, the Project view, Needs you)
const PROPER = ['Claude Code', 'Stacked', 'Separate', 'Remote Control', 'Review board', 'Project view', 'Needs you', 'Agent pane', 'Agent tab', 'Changes view', 'Changes pane',
  'GitHub', 'Jira', 'Claude', 'Codex', 'Slack', 'Google', 'Workbench', 'Fable', 'Opus', 'Sonnet', 'Haiku', 'Go', 'Git',
  'Home', 'Board', 'Settings', 'Queue', 'Comments', 'Tree', 'Grid', 'Stats', 'Environments', 'Gallery', 'Report', 'Implementing',
  'Esc', 'Enter', 'Shift', 'Space', 'Tab', 'Ctrl', 'Cmd', 'Alt', 'Option', 'Delete', 'Del', 'Backspace'];

// SHAPES are where a label is written: [what, the lines it is on, where its expression starts, how
// many arguments come before it]. The label is every string literal of that expression that starts
// with a capital and has a space (one word cannot be Title Case): both sides of a ternary too.
const ANY = /./;
const SHAPES = [
  ['a palette entry', /\bid:\s*['"`]|\bkind:\s*['"`](?:action|scope)['"`]/, /\b(?:title|verb):\s*(?:\(\)\s*=>\s*)?/g, 0],
  ['a palette entry', ANY, /\bfor \(const \[dir, title, keys\] of \[\[/g, 1],
  ['a menu row', /\b(?:action|run):/, /\blabel:\s*/g, 0],
  ['a menu row', ANY, /\b(?:item|menuItem|row)\(\s*/g, 0],
  ['a menu row', ANY, /\b(?:mi|act|a|button|handoffRow|chip|k)\(\s*/g, 1],
  ['a confirm button', /\bconfirm\(/, /\bok:\s*/g, 0],
  ['a settings button', /\bkind:\s*'action'/, /\baction:\s*/g, 0],
  ['a dialog button', ANY, /\b(?:offer|primary)\(\s*/g, 0],
  ['an empty editor hint', /EMPTY_KEYS/, /\[\s*(?=['"`])/g, 0],
];

// exprAt is the expression of src that starts at i, to the comma or closing bracket at its own depth
function exprAt(src, i) {
  let depth = 0, q = '', j = i;
  for (; j < src.length; j++) {
    const c = src[j];
    if (q) { if (c === '\\') j++; else if (c === q) q = ''; continue; }
    if (c === '\n') break;
    if (c === "'" || c === '"' || c === '`') q = c;
    else if ('([{'.includes(c)) depth++;
    else if (')]}'.includes(c)) { if (!depth) break; depth--; } else if (c === ',' && !depth) break;
  }
  return [src.slice(i, j), j];
}
// texts are the string literals of an expression that read as words: a capital first, and a space
const texts = expr => [...expr.matchAll(/(['"`])((?:(?!\1)[^\\\n])*)\1/g)].map(m => m[2]).filter(s => /^\p{Lu}/u.test(s) && /\s/.test(s));

// titled is the words of label that break sentence case: a capitalised word after the first that is
// no proper noun, the first word of a new sentence (after . : ? ! or ·) aside
function titled(label) {
  let text = String(label).replace(/\$\{[^}]*\}/g, ' · ').replace(/&amp;/g, '&');
  for (const p of PROPER) text = text.replace(new RegExp(`(^|[^\\p{L}])${p}(?=$|[^\\p{L}])`, 'gu'), '$1 · ');
  const words = text.split(/\s+/).filter(Boolean), bad = [];
  words.forEach((w, i) => {
    if (i === 0 || /[.:?!·]$/.test(words[i - 1]) || w === '·') return;
    const core = w.replace(/^[^\p{L}]+/u, '');
    if (/^\p{Lu}\p{Ll}/u.test(core)) bad.push(core.replace(/[^\p{L}]+$/u, ''));
  });
  return bad;
}

// consts are the plain constants of src a label can take through \${…}: const NAME = 'words', or
// { key: 'words', … }, on one line: NAME → its words
function consts(src) {
  const out = new Map();
  for (const m of src.matchAll(/\bconst\s+([A-Za-z_$][\w$]*)\s*=\s*(\{[^{}\n]*\}|(['"])(?:(?!\3)[^\\\n])*\3)\s*;/g)) {
    const vals = m[2].startsWith('{') ? [...m[2].matchAll(/:\s*(['"])((?:(?!\1)[^\\\n])*)\1/g)].map(v => v[2]) : [m[2].slice(1, -1)];
    if (vals.length) out.set(m[1], vals);
  }
  return out;
}
// spelled is each way label reads with the constants it takes put in: \${NAME} or \${NAME[…]} as each
// of NAME's words (Z4-10: "New \${KIND_WORDS[kind]} terminal" read "New Shell terminal"); any other
// \${…} stays, read as a break
function spelled(label, known) {
  let out = [label];
  for (const m of new Set(label.match(/\$\{\s*[A-Za-z_$][\w$]*(?:\[[^\]\n]*\])?\s*\}/g) || [])) {
    const vals = known.get(/^\$\{\s*([A-Za-z_$][\w$]*)/.exec(m)[1]);
    if (vals) out = out.flatMap(l => vals.map(v => l.split(m).join(v)));
  }
  return out;
}

// labels lists the labels written in src: [what, label, line]
function labels(src) {
  const out = [];
  src.split('\n').forEach((line, n) => {
    if (/^\s*\/\//.test(line)) return;
    const seen = new Set(), add = (what, label, at) => { if (!seen.has(at)) { seen.add(at); out.push([what, label, n + 1]); } };
    for (const [what, on, start, skip] of SHAPES) {
      if (!on.test(line)) continue;
      for (const m of line.matchAll(start)) {
        let at = m.index + m[0].length;
        for (let k = 0; k < skip; k++) at = exprAt(line, at)[1] + 1;
        const [expr] = exprAt(line, at);
        for (const t of texts(expr)) add(what, t, at + expr.indexOf(t));
      }
    }
    for (const m of line.matchAll(/<(h2|button)\b[^>]*>([^<$]+)<\//g)) if (/\s/.test(m[2].trim())) add(m[1] === 'h2' ? 'a dialog title' : 'a button', m[2].trim(), m.index + m[0].indexOf('>'));
  });
  return out;
}

test('the rule: a second capitalised word is Title Case unless it is a proper noun or starts a sentence', () => {
  const cases = [
    ['Pull in latest main…', []],
    ['Pull In Latest Main…', ['In', 'Latest', 'Main']],
    ['Expand All', ['All']],
    ['Open PR workspace…', []],
    ['Send PR Feedback to the Agent…', ['Feedback', 'Agent']],
    ['Add Slack PRs to the Review board…', []],
    ['Select in Project view', []],
    ['Start a session and send round ${n} · ${g}', []],
    ['Attach terminal · Resume session', []],
    ['Restart Remote Control?', []],
    ['Search and do anything', []],
    ['Go to Symbol', ['Symbol']],
    ['Switch stack: ${name}', []],
    ['Ask in the chat shown: ${words}', []],
    ['Workspace Tree', []],
    ['Open Claude Code', []],
    ['Add &amp; Index', ['Index']],
  ];
  for (const [label, want] of cases) assert.deepStrictEqual(titled(label), want, label);
});

test('a label\'s constants: one taken through \${…} is read in its place, each of its words', () => {
  const known = consts([
    "const KIND_WORDS = { shell: 'Shell', claude: 'Claude' };",
    "const WHERE = 'Review board';",
    "const n = count();",
    "const MAP = { a: { b: 'Nested' } };",
  ].join('\n'));
  assert.deepStrictEqual([...known], [['KIND_WORDS', ['Shell', 'Claude']], ['WHERE', ['Review board']]]);
  const cases = [
    // [label, how it reads, the words that break sentence case]
    ['New ${KIND_WORDS[kind]} terminal', ['New Shell terminal', 'New Claude terminal'], ['Shell']],
    ['Open the ${WHERE}', ['Open the Review board'], []],
    ['Start round ${n}', ['Start round ${n}'], []],
    ['New ${KIND_WORDS[kind] || \'Terminal\'} tab', ['New ${KIND_WORDS[kind] || \'Terminal\'} tab'], []],
  ];
  for (const [label, reads, bad] of cases) {
    assert.deepStrictEqual(spelled(label, known), reads, label);
    assert.deepStrictEqual([...new Set(reads.flatMap(titled))], bad, label);
  }
});

test('the shapes: each finds its labels, both sides of a ternary, and no id, key or tooltip', () => {
  const src = [
    "register({ id: 'a.b', title: 'Close Workspace Tab', icon: 'x', run: () => {} });",
    "register({ id: 'c.d', title: () => (on() ? 'Restore Pane' : 'Maximize Pane'), keys: 'Mod+M' });",
    "items.push(item('Expand All', () => {}));",
    "rows.push({ html: mi(ICON_PULL, 'Pull In Latest Main…'), title: 'Fetch origin main in each repo' });",
    "showMenu(at, [row('Select Opened File', '⌥F1', () => locate())]);",
    "m.innerHTML = `<div class=\"form\"><h2 id=\"pmHead\">Pull In Latest Main</h2>`;",
    "b.innerHTML = '<button class=\"btn\">Run Setup Again</button>';",
    "offer('Show Terminal', () => close());",
    "const EMPTY_KEYS = [['Search and Do Anything', 'Mod+K'], ['Go to File', 'Ctrl+P']];",
    "{ label: st ? 'Mark as Not Reviewed' : 'Mark as Reviewed', kbd: k('toggle'), action: () => go() },",
    "const yes = await CB.confirm({ ...q, ok: 'Take Over' });",
    "for (const [dir, title, keys] of [[1, 'Next Workspace Tab', 'Ctrl+Alt+]']]) {",
    "act('cb.move', 'Move Tab to Opposite Group', g => g);",
  ].join('\n');
  assert.deepStrictEqual(labels(src).map(([, l]) => l),
    ['Close Workspace Tab', 'Restore Pane', 'Maximize Pane', 'Expand All', 'Pull In Latest Main…', 'Select Opened File', 'Pull In Latest Main', 'Run Setup Again', 'Show Terminal',
      'Search and Do Anything', 'Go to File', 'Mark as Not Reviewed', 'Mark as Reviewed', 'Take Over', 'Next Workspace Tab', 'Move Tab to Opposite Group']);
});

test('every label in web/ is in sentence case', () => {
  const found = [];
  for (const f of fs.readdirSync(WEB).filter(n => n.endsWith('.js')).sort()) {
    const src = fs.readFileSync(path.join(WEB, f), 'utf8'), known = consts(src);
    for (const [what, label, line] of labels(src)) {
      for (const read of spelled(label, known)) {
        const bad = titled(read);
        if (bad.length) found.push(`${f}:${line} ${what} "${label}"${read === label ? '' : ` read "${read}"`} (${bad.join(', ')})`);
      }
    }
  }
  assert.deepStrictEqual(found, [], 'a label in Title Case: write it as a sentence, or add a proper noun to PROPER');
});
