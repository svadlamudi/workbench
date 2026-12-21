// Tests for the Work on Task dialog's pure helpers (web/taskworkutil.js), held to taskspace.go's
// folder names and acceptance criteria by the fixtures of testdata/taskspace, which go test reads
// too, the clones' folder as the profile names it (test/fixtures/profile.json, and profile-off.json
// without one), and for taskwork.css, whose colours are theme tokens as test/theme.test.js holds the
// other stylesheets to. Run with: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const u = require('../web/taskworkutil.js');
const P = require('../web/profile.js');

const root = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8');
const fixture = name => JSON.parse(read('testdata', 'taskspace', name));
const translit = JSON.parse(read('web', 'translit.json'));
const ON = JSON.parse(read('test', 'fixtures', 'profile.json'));
const OFF = JSON.parse(read('test', 'fixtures', 'profile-off.json'));
// The stand-in list's tasks: the task with links, a note and files, one with work, the flaky test.
const [LINKED, PARKED, FLAKY] = fixture('list.json').items;

test.afterEach(() => P.reset());

test('starts on the kind the tidy agent guessed, else research', () => {
  P.set(ON);
  assert.strictEqual(u.kindOf(LINKED), 'research', 'no guess');
  assert.strictEqual(u.kindOf(LINKED, 'code'), 'code');
  assert.strictEqual(u.kindOf({ ...LINKED, kind: 'other' }), 'other', 'the task carries the guess');
  assert.strictEqual(u.kindOf({ ...LINKED, kind: 'other' }, 'code'), 'code', 'a guess given beats the task\'s');
  assert.strictEqual(u.kindOf({ ...LINKED, kind: 'chore' }, 'Code'), 'research', 'no kind it knows');
  assert.strictEqual(u.kindOf(null), 'research');
  assert.deepStrictEqual(u.KINDS.map(k => u.KIND_LABELS[k]), ['Code', 'Research', 'Other']);
  assert.deepStrictEqual(u.kinds(), u.KINDS, 'every kind with a ticket tool');
  P.set(OFF);
  assert.deepStrictEqual(u.kinds(), ['research', 'other'], 'no Code task without a ticket tool, as its no-ticket item needs one');
  assert.strictEqual(u.kindOf(LINKED, 'code'), 'research', 'a guess of Code starts on research');
  assert.strictEqual(u.kindOf({ ...LINKED, kind: 'other' }, 'code'), 'other', 'or on the task\'s own kind');
});

test('titles the work with the task\'s text, cut after a word to fit', () => {
  assert.ok(LINKED.text && !LINKED.text.includes('\n') && [...LINKED.text].length <= u.LIMITS.title, 'the fixture\'s task is one short line');
  assert.strictEqual(u.titleOf(LINKED), LINKED.text);
  assert.strictEqual(u.titleOf({ text: '  Fix\tthe\n flaky  test ' }), 'Fix the flaky test');
  const words = Array.from({ length: 60 }, (_, i) => 'word' + i).join(' ');
  const t = u.titleOf({ text: words });
  assert.ok([...t].length <= u.LIMITS.title && words.startsWith(t) && !t.endsWith(' '), t);
  assert.ok(words.slice(t.length).startsWith(' '), 'cut after a word');
  assert.strictEqual([...u.titleOf({ text: 'é'.repeat(300) })].length, u.LIMITS.title, 'one long word is cut where it must be');
  assert.strictEqual(u.titleOf({}), '');
});

test('words a deadline as TASK.md does', () => {
  assert.strictEqual(u.dueText('2026-10-28'), 'Wednesday 2026-10-28');
  assert.strictEqual(u.dueText('2026-10-28T15:00'), 'Wednesday 2026-10-28 15:00');
  assert.strictEqual(u.dueText('2026-11-01T09:05'), 'Sunday 2026-11-01 09:05');
  for (const v of ['next week', '2026-02-30', '2026-10-28T25:00', '2026-10-28T10:60', '2026-10-28 15:00', '']) assert.strictEqual(u.dueText(v), v, v);
});

test('fills in the instructions from the task, its deadline, refs and resources, none of it a list item', () => {
  const note = LINKED.resources.find(r => r.kind === 'note');
  const want = [
    LINKED.text,
    '',
    'Due: Wednesday 2026-10-28 15:00',
    `Ticket: ${LINKED.ref.ticket}`,
    `Pull request: ${LINKED.ref.pr}`,
    'Link: RFC draft [v2] <https://docs.example.com/rfc?draft=2#scope>',
    'Note: Meeting notes',
    `> ${note.text.split(/\r?\n/)[0]}`,
    '>',
    '> # not a heading',
    '> use the EU one',
    'File: spec.pdf',
    'File: ../../evil.sh',
    'File: gone.txt',
    'Link: Sneaky <javascript:alert(1)>',
    'File: x',
    'File: SPEC.pdf',
    'File: link.txt',
  ].join('\n');
  assert.strictEqual(u.instructions(LINKED), want);
  assert.deepStrictEqual(u.criteria(want), [], 'a Code task would take no resource for a criterion');
  assert.strictEqual(u.instructions(FLAKY), 'Fix the flaky dashboard test\n\nFile: trace.log');
  assert.strictEqual(u.instructions({ text: 'Plain' }), 'Plain');
  assert.strictEqual(u.instructions({ text: 'Untitled note', resources: [{ kind: 'note', text: '' }, { kind: 'link', url: 'https://x.example' }, { kind: 'mystery' }] }),
    'Untitled note\n\nNote: untitled\nLink: <https://x.example>');
});

test('quotes notes in excerpts, then by their titles, to stay within the limit', () => {
  const note = (i, n) => ({ id: 'r' + i, kind: 'note', title: 'Note ' + i, text: ('line of the note ' + i + '\n').repeat(n) });
  const three = u.instructions({ text: 'Big', resources: [note(1, 250), note(2, 250), note(3, 250)] });
  assert.ok(u.bytes(three) <= u.LIMITS.instructions, u.bytes(three));
  assert.match(three, /^Big\n\nNote: Note 1\n> line of the note 1 line of the note 1 .*…\nNote: Note 2\n/);
  const many = u.instructions({ text: 'Huge', resources: Array.from({ length: 60 }, (_, i) => note(i, 250)) });
  assert.ok(u.bytes(many) <= u.LIMITS.instructions && !many.includes('>'), 'titles alone');
  assert.match(many, /^Huge\n\nNote: Note 0\nNote: Note 1\n/);
});

test('takes the acceptance criteria as taskspace.go does (testdata/taskspace/criteria.json)', () => {
  for (const c of fixture('criteria.json')) assert.deepStrictEqual(u.criteria(c.instructions), c.criteria, c.name);
  const many = '- one more\n'.repeat(40) + '- ' + 'é'.repeat(600);
  assert.strictEqual(u.criteria(many).length, u.LIMITS.criteria);
  assert.deepStrictEqual(u.criteria('- ' + 'é'.repeat(600)), ['é'.repeat(u.LIMITS.criterion)]);
  assert.deepStrictEqual(u.criteria('\r\n- one\r\n2. two\r\n'), ['one', 'two'], 'CRLF');
});

test('names the folder as taskspace.go does (testdata/taskspace/names.json)', () => {
  for (const c of fixture('names.json')) {
    const got = u.spaceName(c.title, c.id, translit);
    assert.strictEqual(got, c.name, c.title);
    assert.match(got, /^task-[a-z0-9]+(?:-[a-z0-9]+)*$/);
    assert.ok((got + '-999').length <= u.LIMITS.name, got);
  }
  assert.strictEqual(u.spaceName('Café', 't1'), 'task-caf', 'without the table its letters go, as before it loaded');
  assert.strictEqual(u.spaceName('constructor', 't1', translit), 'task-constructor', 'only the table\'s own keys');
});

test('names the clones\' folder as the profile has it, and says when there is no clone to pick', () => {
  P.set(ON);
  assert.deepStrictEqual([u.clonesUnder(), u.noClonesText()], [' under ~/code', 'No clones under ~/code: the ticket session picks its repos']);
  P.set(OFF);
  assert.deepStrictEqual([u.clonesUnder(), u.noClonesText()], ['', 'No clones_dir set: the ticket session picks its repos']);
});

test('finds the directory the spaces sit in', () => {
  assert.strictEqual(u.spacesDir({ spaces: [{ key: 'PROJ-1003', path: '/Users/me/code/spaces/PROJ-1003' }] }), '/Users/me/code/spaces');
  assert.strictEqual(u.spacesDir({ spaces: [] }), '');
  assert.strictEqual(u.spacesDir(null), '');
});

test('offers the clones, checking those the task points at', () => {
  const data = { tickets: [{ key: 'PROJ-1003', repos: [{ name: 'worker' }, { name: 'Lib' }] }, { key: 'PROJ-1016', repos: [{ name: 'jobs' }] }] };
  const task = { text: 'Port the web#12 fix, then https://github.com/x/media#7 and api.git#2', ref: { ticket: 'PROJ-1003', pr: 'https://github.com/acme/api/pull/175' } };
  assert.deepStrictEqual(u.repoChoices(['worker', 'lib', 'web', 'api', 'media', 'jobs', 'api', 7], task, data), [
    { name: 'worker', on: true }, { name: 'lib', on: true }, { name: 'web', on: true }, { name: 'api', on: true },
    { name: 'media', on: false }, { name: 'jobs', on: false },
  ]);
  assert.deepStrictEqual(u.repoChoices(['api'], FLAKY, null), [{ name: 'api', on: false }]);
  assert.deepStrictEqual(u.repoChoices(null, task, data), []);
});

test('checks the fields as taskspace.go does and makes the request', () => {
  const ok = { title: '  Fix the  flaky test ', kind: 'code', instructions: '\r\nMake it pass.\r\n- Twice\r\n', agent: 'codex', model: 'claude-opus-5-5', effort: 'high', repos: ['api', ' api ', '', 'worker'] };
  assert.deepStrictEqual(u.request(ok), { body: { title: 'Fix the flaky test', kind: 'code', instructions: 'Make it pass.\n- Twice', agent: 'claude', model: 'claude-opus-5-5', effort: 'high', repos: ['api', 'worker'] } });
  assert.deepStrictEqual(u.request({ ...ok, kind: 'research' }).body, { title: 'Fix the flaky test', kind: 'research', instructions: 'Make it pass.\n- Twice', agent: 'codex', model: 'claude-opus-5-5', effort: 'high' });
  assert.strictEqual(u.request({ ...ok, kind: 'other', agent: 'gemini' }).body.agent, 'claude');
  const bad = [
    [{ title: ' ' }, 'title', 'A title is required'],
    [{ title: 'x'.repeat(201) }, 'title', 'The title is 201 characters, at most 200'],
    [{ kind: 'chore' }, 'kind', 'Pick Code, Research or Other'],
    [{ instructions: ' \n ' }, 'instructions', 'Instructions are required: the work starts from them'],
    [{ instructions: 'é'.repeat(4097) }, 'instructions', 'The instructions are 8194 bytes, at most 8192: shorten them'],
    [{ repos: Array.from({ length: 21 }, (_, i) => 'r' + i) }, 'repos', '21 repos, at most 20'],
  ];
  for (const [patch, field, message] of bad) assert.deepStrictEqual(u.request({ ...ok, ...patch }), { message, field }, message);
});

test('taskwork.css names no colour but the theme tokens, and only tokens app.css and shell.css define', () => {
  const css = read('web', 'taskwork.css').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.deepStrictEqual(css.match(/#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?)\(/gi), null);
  const defined = new Set([...read('web', 'app.css').matchAll(/(--[\w-]+)\s*:/g), ...read('web', 'shell.css').matchAll(/(--[\w-]+)\s*:/g), ...css.matchAll(/(--[\w-]+)\s*:/g)].map(m => m[1]));
  for (const [, name] of css.matchAll(/var\((--[\w-]+)/g)) assert.ok(defined.has(name), `taskwork.css uses ${name}, which nothing defines`);
});

test('keeps a task with work as it is', () => {
  assert.strictEqual(PARKED.work.kind, 'research', 'the fixture\'s task with work');
  assert.strictEqual(u.instructions(PARKED), `${PARKED.text}\n\nTicket: ${PARKED.ref.ticket}`);
});
