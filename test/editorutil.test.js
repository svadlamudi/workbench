// Tests for the pure helpers of the editor's actions and menus: actionutil (web/editoractions.js:
// Copy Special formats, links, Find in Files, git and Claude Code helpers) and menuutil
// (web/ctxmenu.js: menu placement and keyboard steps). Run with: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const u = require('../web/editoractions.js');
const m = require('../web/ctxmenu.js');

const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sel = (sl, sc, el, ec) => ({ startLineNumber: sl, startColumn: sc, endLineNumber: el, endColumn: ec });

test('lineSpan leaves out a last line the selection ends at column 1 of', () => {
  assert.deepStrictEqual(u.lineSpan(sel(10, 5, 10, 5)), [10, 10], 'a caret is its line');
  assert.deepStrictEqual(u.lineSpan(sel(10, 1, 12, 8)), [10, 12]);
  assert.deepStrictEqual(u.lineSpan(sel(10, 1, 13, 1)), [10, 12], 'IntelliJ: ending at column 1 excludes that line');
  assert.deepStrictEqual(u.lineSpan(sel(10, 3, 10, 1)), [10, 10], 'one line stays one line');
  assert.deepStrictEqual(u.lineSpan(sel(13, 1, 10, 4)), [10, 12], 'a reversed selection reads the same way');
  assert.strictEqual(u.spanText(4, 4), '4');
  assert.strictEqual(u.spanText(4, 9), '4-9');
});

test('codeBlock fences code longer than its backtick runs, tagged with the language', () => {
  assert.strictEqual(u.codeBlock('web/app.js:3-4', 'const a = 1;\nlet b;', 'javascript'), 'web/app.js:3-4\n```js\nconst a = 1;\nlet b;\n```\n');
  assert.strictEqual(u.codeBlock('', 'x', 'go'), '```go\nx\n```\n', 'no header line when empty');
  const md = u.codeBlock('README.md:1-3', 'see ```go\nfmt\n```', 'markdown');
  assert.ok(md.startsWith('README.md:1-3\n````md\n') && md.endsWith('\n````\n'), md);
  assert.strictEqual(u.fence('a ````` b'), '``````');
  assert.strictEqual(u.fenceTag('pgsql'), 'sql');
  assert.strictEqual(u.fenceTag('gomod'), '');
  assert.strictEqual(u.fenceTag('plaintext'), '');
  assert.strictEqual(u.fenceTag('elixir'), 'elixir', 'unknown ids pass through as tags');
});

test('deepLink matches app.js stateHash: l= highlights, c= only places the caret', () => {
  const base = 'http://127.0.0.1:7878/';
  assert.strictEqual(u.deepLink(base, 'cb', '/p/a b/main.go', [[9, 19]], 10), 'http://127.0.0.1:7878/#p=cb&f=%2Fp%2Fa+b%2Fmain.go&l=10-20');
  assert.strictEqual(u.deepLink(base, 'cb', '/p/main.go', [[4, 4], [9, 11]], 1), base + '#p=cb&f=%2Fp%2Fmain.go&l=5%2C10-12');
  assert.strictEqual(u.deepLink(base, 'cb', '/p/main.go', null, 42), base + '#p=cb&f=%2Fp%2Fmain.go&c=42');
  const q = new URLSearchParams(u.deepLink(base, 'x', '/p/q.go', [[0, 2]], 1).split('#')[1]);
  assert.deepStrictEqual([q.get('p'), q.get('f'), q.get('l')], ['x', '/p/q.go', '1-3']);
});

test('githubLink builds blob links with line anchors and says when lines may differ', () => {
  const remote = { blob: 'https://github.com/o/r/blob/abc123/web/app.js', rel: 'web/app.js', ref: 'abc123', refKind: 'commit', branch: 'feat', tracked: true, dirty: false };
  assert.deepStrictEqual(u.githubLink(remote, 10, 20), { url: remote.blob + '#L10-L20', note: '' });
  assert.strictEqual(u.githubLink(remote, 7, 7).url, remote.blob + '#L7');
  assert.strictEqual(u.githubLink(remote, 0, 0).url, remote.blob, 'a whole-file link has no anchor');
  const md = { ...remote, blob: 'https://github.com/o/r/blob/abc123/README.md', rel: 'README.md' };
  assert.strictEqual(u.githubLink(md, 3, 4).url, md.blob + '?plain=1#L3-L4', 'Markdown needs ?plain=1 for line anchors');
  assert.match(u.githubLink({ ...remote, refKind: 'branch', ref: 'feat' }, 1, 1).note, /not pushed.*feat/);
  assert.match(u.githubLink({ ...remote, refKind: 'default', ref: 'main' }, 1, 1).note, /feat is not on GitHub.*main/);
  assert.match(u.githubLink({ ...remote, dirty: true }, 1, 1).note, /uncommitted/);
  assert.match(u.githubLink({ ...remote, tracked: false, dirty: true }, 1, 1).note, /not committed/);
  assert.strictEqual(u.githubLink({ ...remote, blob: '' }, 1, 1), null);
  assert.strictEqual(u.githubURL(remote, 5, 9), remote.blob + '#L5-L9');
  assert.strictEqual(u.githubURL({ ...remote, blob: '' }, 5, 9), null);
  assert.strictEqual(u.githubLink(null, 1, 1), null);
  assert.strictEqual(u.commitLink({ web: 'https://github.com/o/r' }, 'abc'), 'https://github.com/o/r/commit/abc');
  assert.strictEqual(u.commitLink({ web: '' }, 'abc'), null);
});

test('ideURL opens IntelliJ IDEA and GoLand at a 1-based line', () => {
  assert.strictEqual(u.ideURL('goland', '/Users/me/src/a b/main.go', 12), 'goland://open?file=%2FUsers%2Fme%2Fsrc%2Fa%20b%2Fmain.go&line=12');
  assert.strictEqual(u.ideURL('idea', '/p/x.go', 1), 'idea://open?file=%2Fp%2Fx.go&line=1');
  assert.strictEqual(u.ideURL('idea', '/p/x.go'), 'idea://open?file=%2Fp%2Fx.go');
});

test('googleURL collapses whitespace and keeps 200 characters', () => {
  assert.strictEqual(u.googleURL('  context.WithTimeout\n\t(ctx) '), 'https://www.google.com/search?q=context.WithTimeout%20(ctx)');
  assert.strictEqual(u.searchText('x'.repeat(300)).length, 200);
  assert.strictEqual(u.googleURL('   \n '), null);
  assert.strictEqual(u.googleURL(''), null);
});

test('relTo and repoOf place paths in directories and repos', () => {
  assert.strictEqual(u.relTo('/p/ws/worker/main.go', '/p/ws'), 'worker/main.go');
  assert.strictEqual(u.relTo('/p/ws/worker/main.go', '/p/ws/'), 'worker/main.go');
  assert.strictEqual(u.relTo('/p/wsx/main.go', '/p/ws'), null);
  assert.strictEqual(u.relTo('/p/ws', '/p/ws'), null);
  assert.strictEqual(u.relTo('/p/x', ''), null);
  const repos = [{ path: '' }, { path: 'worker' }, { path: 'worker/vendor/x' }, { path: 'api' }];
  assert.strictEqual(u.repoOf('worker/api/a.go', repos).path, 'worker');
  assert.strictEqual(u.repoOf('worker/vendor/x/y.go', repos).path, 'worker/vendor/x');
  assert.strictEqual(u.repoOf('Makefile', repos).path, '');
  assert.strictEqual(u.repoOf('cloudy/a.go', repos).path, '', 'a name prefix is not a directory');
  assert.strictEqual(u.repoOf('a.go', [{ path: 'worker' }]), null);
  assert.strictEqual(u.repoOf('a.go', undefined), null);
});

test('reference names the Go symbols enclosing a line under the import path', () => {
  const symbols = [
    { name: 'server', depth: 0, start: 10, end: 20 }, { name: 'mux', depth: 1, start: 12, end: 12 },
    { name: '(*server).handle', depth: 0, start: 30, end: 60 }, { name: 'helper', depth: 0, start: 70, end: 80 },
  ];
  assert.strictEqual(u.reference({ importPath: 'example.com/m/pkg', symbols, line: 40, rel: 'pkg/s.go', language: 'go' }), 'example.com/m/pkg.(*server).handle');
  assert.strictEqual(u.reference({ importPath: 'example.com/m/pkg', symbols, line: 12, rel: 'pkg/s.go', language: 'go' }), 'example.com/m/pkg.server.mux');
  assert.strictEqual(u.reference({ importPath: 'example.com/m/pkg', symbols, line: 2, rel: 'pkg/s.go', language: 'go' }), 'example.com/m/pkg', 'outside every symbol: the package');
  assert.strictEqual(u.reference({ importPath: '', symbols, line: 40, rel: 'pkg/s.go', language: 'go' }), 'pkg/s.go:41', 'no import path: path and line');
  assert.strictEqual(u.reference({ importPath: 'x', symbols: [], line: 4, rel: 'web/app.js', language: 'javascript' }), 'web/app.js:5');
});

test('kbdLabel shows keys the way macOS and other systems do', () => {
  assert.strictEqual(u.kbdLabel('Mod+Alt+K', true), '⌥⌘K');
  assert.strictEqual(u.kbdLabel('Mod+Alt+K', false), 'Ctrl+Alt+K');
  assert.strictEqual(u.kbdLabel('Ctrl+Alt+Shift+Down', true), '⌃⌥⇧↓');
  assert.strictEqual(u.kbdLabel('Ctrl+Alt+Shift+Down', false), 'Ctrl+Alt+Shift+↓');
  assert.strictEqual(u.kbdLabel('Ctrl+G', true), '⌃G');
  assert.strictEqual(u.kbdLabel('Alt+F7 / Ctrl+G', false), 'Alt+F7 / Ctrl+G');
  assert.strictEqual(u.kbdLabel('Shift+F7', true), '⇧F7');
  assert.strictEqual(u.kbdLabel('Alt+Space', true), '⌥Space');
  assert.strictEqual(u.kbdLabel('F8', false), 'F8');
  assert.strictEqual(u.kbdLabel('', true), '');
});

test('pasteText sends path:lines over a fenced block, relative to the session directory', () => {
  const sel = { path: '/p/ws/worker/api/a.go', a: 10, b: 12, code: 'func f() {\n\treturn\n}', language: 'go' };
  assert.strictEqual(u.pasteText({ ...sel, cwd: '/p/ws' }), 'worker/api/a.go:10-12\n```go\nfunc f() {\n\treturn\n}\n```\n');
  assert.strictEqual(u.pasteText({ ...sel, cwd: '/Users/me/src/web' }), '/p/ws/worker/api/a.go:10-12\n```go\nfunc f() {\n\treturn\n}\n```\n', 'outside the session directory: absolute');
  assert.strictEqual(u.pasteText({ ...sel, cwd: '' }).split('\n')[0], '/p/ws/worker/api/a.go:10-12');
  assert.strictEqual(u.pasteText({ ...sel, a: 7, b: 7, cwd: '/p/ws', empty: true }), 'worker/api/a.go:7 ', 'no selection: a reference to type after');
  assert.ok(!/\r/.test(u.pasteText({ ...sel, cwd: '/p/ws' })));
});

test('askText puts the question above the lines and stays under its byte limit', () => {
  const short = u.askText({ question: ' What does it return? ', rel: 'a.go', a: 3, b: 4, code: 'x := 1\ny := 2', language: 'go' });
  assert.strictEqual(short, 'What does it return?\n\na.go:3-4\n```go\nx := 1\ny := 2\n```\n');
  assert.strictEqual(u.askText({ question: '', rel: 'a.go', a: 3, b: 3, code: 'x', language: 'go' }), 'a.go:3\n```go\nx\n```\n');
  const code = Array.from({ length: 2000 }, (_, i) => `line ${i} ${'é'.repeat(20)}`).join('\n');
  const long = u.askText({ question: 'Why?', rel: 'big.go', a: 1, b: 2000, code, language: 'go' }, 6000);
  assert.ok(u.utf8Length(long) <= 6000, 'within the limit: ' + u.utf8Length(long));
  assert.match(long, /\((\d+) more lines left out; the file has them\)\n$/);
  const kept = Number(/\((\d+) more/.exec(long)[1]);
  assert.ok(kept > 1000 && kept < 2000, 'cut at a line, keeping as many as fit: ' + kept);
  const huge = u.askText({ question: 'Q', rel: 'min.js', a: 1, b: 1, code: 'x'.repeat(20000), language: 'javascript' }, 3000);
  assert.ok(u.utf8Length(huge) <= 3000 && huge.includes('…'), 'one long line is cut too');
  assert.strictEqual(u.utf8Length('aé€😀'), 1 + 2 + 3 + 4);
});

test('claudeTarget: the shown claude terminal, else the ticket session, else the latest claude', () => {
  const ws = '/p/ws';
  const list = [
    { name: 'ws-sh-1', kind: 'shell', workspace: ws, activity: 900 },
    { name: 'ws-claude-1', kind: 'claude', workspace: ws, activity: 100 },
    { name: 'ws-claude-2', kind: 'claude', workspace: ws, activity: 300, command: '2.1.301' },
    { name: 'other-claude', kind: 'claude', workspace: '/p/other', activity: 999 },
    { name: 'dead-claude', kind: 'claude', workspace: ws, activity: 1000, dead: true },
  ];
  assert.strictEqual(u.claudeTarget(list, { workspace: ws }).name, 'ws-claude-2', 'the most recently active, by tag not command');
  assert.strictEqual(u.claudeTarget(list, { workspace: ws, shown: 'ws-claude-1' }).name, 'ws-claude-1', 'the shown terminal wins');
  assert.strictEqual(u.claudeTarget(list, { workspace: ws, shown: 'other-claude' }).name, 'other-claude', 'even in another workspace');
  assert.strictEqual(u.claudeTarget(list, { workspace: ws, shown: 'ws-sh-1' }).name, 'ws-claude-2', 'a shown shell does not count');
  assert.strictEqual(u.claudeTarget(list, { workspace: ws, shown: 'dead-claude' }).name, 'ws-claude-2', 'nor an exited claude');
  const withTicket = [...list, { name: 'PROJ-1-claude', kind: 'claude', role: 'ticket', ticket: 'PROJ-1', workspace: ws, activity: 1 }];
  assert.strictEqual(u.claudeTarget(withTicket, { workspace: ws }).name, 'PROJ-1-claude', 'the ticket session before others');
  assert.strictEqual(u.claudeTarget(list, { workspace: '/p/none' }), null);
  assert.strictEqual(u.claudeTarget(null, {}), null);
  assert.strictEqual(u.sessionLabel({ name: 'PROJ-1-claude', ticket: 'PROJ-1', kind: 'claude' }), 'PROJ-1-claude', 'as the terminal tabs name it');
  assert.strictEqual(u.sessionLabel({ name: 'PROJ-1-4', ticket: 'PROJ-1', kind: 'claude' }), 'PROJ-1-4');
  assert.strictEqual(u.sessionLabel({ name: 'ws-claude-2', kind: 'claude' }), 'ws-claude-2');
});

test('file masks match like the server: names anywhere, slashed paths from the scope, ! leaves out', () => {
  const masks = u.parseMasks(' *.go , !*_test.go, ,!./vendor/** ');
  assert.deepStrictEqual(masks, [{ glob: '*.go', exclude: false }, { glob: '*_test.go', exclude: true }, { glob: 'vendor/**', exclude: true }]);
  assert.ok(u.maskMatch(masks, 'main.go'));
  assert.ok(u.maskMatch(masks, 'worker/api/handler.go'));
  assert.ok(!u.maskMatch(masks, 'worker/api/handler_test.go'));
  assert.ok(!u.maskMatch(masks, 'vendor/x/y.go'));
  assert.ok(!u.maskMatch(masks, 'README.md'));
  assert.ok(u.maskMatch(u.parseMasks('!*.md'), 'web/app.js'), 'only exclusions: everything else passes');
  assert.ok(u.maskMatch(u.parseMasks(''), 'any/thing'));
  assert.ok(u.maskMatch(u.parseMasks('*.GO'), 'a/b.go'), 'case-insensitive');
  assert.ok(u.maskMatch(u.parseMasks('web/*.js'), 'web/app.js'));
  assert.ok(!u.maskMatch(u.parseMasks('web/*.js'), 'web/vendor/x.js'), '* stays in one directory');
  assert.ok(u.maskMatch(u.parseMasks('web/**/*.js'), 'web/vendor/x.js'));
  assert.ok(u.maskMatch(u.parseMasks('web/**/*.js'), 'web/app.js'), '**/ matches no directory too');
  assert.ok(u.maskMatch(u.parseMasks('?.go'), 'x/a.go'));
  assert.ok(!u.maskMatch(u.parseMasks('?.go'), 'ab.go'));
  assert.ok(u.maskMatch(u.parseMasks('*.[ch]'), 'x.h'));
  assert.ok(u.maskMatch(u.parseMasks('a+b.(x).go'), 'a+b.(x).go'), 'regex characters are literal');
});

test('markHTML marks matches, drops indentation and escapes', () => {
  assert.strictEqual(u.markHTML('\t\treturn a < b', [[11, 12]], esc), 'return a <mark>&lt;</mark> b');
  assert.strictEqual(u.markHTML('foo foo', [[4, 7], [0, 3]], esc, { trim: false }), '<mark>foo</mark> <mark>foo</mark>');
  assert.strictEqual(u.markHTML('abcdef', [[1, 4], [2, 5]], esc, { trim: false }), 'a<mark>bcde</mark>f', 'overlaps merge');
  assert.strictEqual(u.markHTML('    x', [[0, 5]], esc), '<mark>x</mark>', 'a match in the indentation is clipped');
  assert.strictEqual(u.markHTML('x'.repeat(400), [[350, 360]], esc).length, 300);
});

test('cutLine cuts long lines around the first match, like the server', () => {
  assert.deepStrictEqual(u.cutLine('short line', [[6, 10]]), { text: 'short line', cut: 0, ranges: [[6, 10]] });
  const line = 'a'.repeat(1000) + 'NEEDLE' + 'b'.repeat(1000);
  const c = u.cutLine(line, [[1000, 1006]]);
  assert.strictEqual(c.text.length, 400);
  assert.strictEqual(c.text.slice(c.ranges[0][0], c.ranges[0][1]), 'NEEDLE');
  assert.strictEqual(c.cut + c.ranges[0][0], 1000);
});

test('hitsByLine turns model matches into per-line results', () => {
  const lines = ['package main', 'func main() { main() }', 'x', 'main', 'end'];
  const text = n => lines[n - 1];
  const ranges = [
    { startLineNumber: 2, startColumn: 6, endLineNumber: 2, endColumn: 10 },
    { startLineNumber: 2, startColumn: 15, endLineNumber: 2, endColumn: 19 },
    { startLineNumber: 4, startColumn: 1, endLineNumber: 5, endColumn: 2 },
  ];
  const hits = u.hitsByLine(ranges, text, { path: '/p/main.go', rel: 'main.go', repo: '' });
  assert.deepStrictEqual(hits.map(h => [h.line, h.col, h.ranges, h.unsaved]), [[1, 5, [[5, 9], [14, 18]], true], [3, 0, [[0, 4]], true]]);
  assert.strictEqual(hits[0].path, '/p/main.go');
  assert.strictEqual(u.hitsByLine(ranges, text, {}, 1).length, 1, 'perFile caps the lines');
});

test('mergeUnsaved swaps the server matches of unsaved files for the editor ones', () => {
  const server = [{ path: '/p/b.go', line: 3 }, { path: '/p/a.go', line: 9 }, { path: '/p/c.go', line: 1 }];
  const unsaved = new Map([['/p/a.go', [{ path: '/p/a.go', line: 2, unsaved: true }]], ['/p/c.go', []]]);
  assert.deepStrictEqual(u.mergeUnsaved(server, unsaved).map(x => `${x.path}:${x.line}`), ['/p/a.go:2', '/p/b.go:3']);
  assert.deepStrictEqual(u.mergeUnsaved([], new Map()), []);
  const groups = u.groupByFile([{ path: '/a', rel: 'a', line: 1 }, { path: '/a', rel: 'a', line: 5 }, { path: '/b', line: 2 }]);
  assert.deepStrictEqual(groups.map(g => [g.path, g.rel, g.items.map(x => x.i)]), [['/a', 'a', [0, 1]], ['/b', '/b', [2]]]);
  assert.strictEqual(u.countHits([{ ranges: [[0, 1], [3, 4]] }, { ranges: [] }]), 3);
});

test('findSummary counts matches and files', () => {
  assert.strictEqual(u.findSummary({ hits: 12, files: 3, ms: 25 }), '12 matches in 3 files · 25 ms');
  assert.strictEqual(u.findSummary({ hits: 1, files: 1, ms: 4 }), '1 match in 1 file · 4 ms');
  assert.strictEqual(u.findSummary({ hits: 2000, files: 32, ms: 61, truncated: true }), '2000+ matches in 32 files · 61 ms');
  assert.strictEqual(u.findSummary({ hits: 3, files: 2, ms: 10000, timedOut: true }), '3 matches in 2 files · 10000 ms · timed out');
});

test('ago speaks the one clock, paneutil.when, from unix seconds', () => {
  const now = 1_700_000_000;
  assert.strictEqual(u.ago(now - 5, now), 'now');
  assert.strictEqual(u.ago(now - 300, now), '5m ago');
  assert.strictEqual(u.ago(now - 7200, now), '2h ago');
  // past a day the day and the time, past a week the date, the year once it is another: local
  assert.match(u.ago(now - 3 * 86400, now), /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun) \d\d:\d\d$/);
  assert.match(u.ago(now - 95 * 86400, now), /^[A-Z][a-z]{2} \d+$/);
  assert.match(u.ago(now - 800 * 86400, now), /^[A-Z][a-z]{2} \d+ \d{4}$/);
  assert.strictEqual(u.ago(now + 100, now), 'now', 'a clock ahead is now');
});

test('blameRows reads git blame by line and marks runs of one commit', () => {
  const Z = '0'.repeat(40), A = 'a'.repeat(40), B = 'b'.repeat(40);
  const res = {
    lines: [{ line: 12, commit: A, orig: 10 }, { line: 10, commit: A, orig: 8 }, { line: 11, commit: A, orig: 9 }, { line: 13, commit: Z, orig: 13 }, { line: 14, commit: B, orig: 2 }],
    commits: { [A]: { author: 'Ann', mail: '<ann@x>', time: 100, summary: 'Add x', file: 'a.go' }, [B]: { author: 'Bob', mail: '', time: 50, summary: 'Fix', file: 'old.go' } },
  };
  const rows = u.blameRows(res);
  assert.deepStrictEqual(rows.map(r => [r.line, r.short, r.first, r.uncommitted]), [[10, 'aaaaaaaa', true, false], [11, 'aaaaaaaa', false, false], [12, 'aaaaaaaa', false, false], [13, '', true, true], [14, 'bbbbbbbb', true, false]]);
  assert.strictEqual(rows[4].file, 'old.go');
  assert.match(u.blameText(rows[0], 100 + 86400 * 2), /^Ann, (Mon|Tue|Wed|Thu|Fri|Sat|Sun) \d\d:\d\d · Add x$/);
  assert.strictEqual(u.blameText(rows[3]), 'Not committed yet');
  assert.deepStrictEqual(u.blameRows({}), []);
});

test('patchRows numbers the lines of a git log -L patch', () => {
  const patch = 'diff --git a/a.go b/a.go\n--- a/a.go\n+++ b/a.go\n@@ -10,3 +10,4 @@ func f() {\n ctx\n-old\n+new\n+more\n--- not a header\n\\ No newline at end of file\n';
  const rows = u.patchRows(patch);
  assert.deepStrictEqual(rows.map(r => [r.kind, r.oldNo, r.newNo, r.text]), [
    ['meta', null, null, 'diff --git a/a.go b/a.go'], ['meta', null, null, '--- a/a.go'], ['meta', null, null, '+++ b/a.go'],
    ['hunk', null, null, '@@ -10,3 +10,4 @@ func f() {'], ['ctx', 10, 10, 'ctx'], ['del', 11, null, 'old'], ['add', null, 11, 'new'], ['add', null, 12, 'more'],
    ['del', 12, null, '-- not a header'], ['meta', null, null, '\\ No newline at end of file'],
  ]);
  assert.deepStrictEqual(u.patchRows(''), []);
});

test('historyNote explains mapped, uncommitted and cut histories', () => {
  assert.match(u.historyNote({ commits: [], uncommitted: true }, 1, 2), /not committed yet/);
  assert.match(u.historyNote({ commits: [{}], mapped: true, start: 4, end: 9 }, 1, 2), /lines 5-10 of HEAD/);
  assert.match(u.historyNote({ commits: [{}, {}], truncated: true, start: 0, end: 1 }, 1, 2), /the 2 latest commits/);
  assert.strictEqual(u.historyNote({ commits: [{}], start: 0, end: 1 }, 1, 2), '');
  assert.strictEqual(u.historyNote(null), '');
});

test('menu placement flips at the pointer and clamps', () => {
  assert.deepStrictEqual(m.place(100, 100, 200, 300, 1000, 800), { left: 100, top: 100 });
  assert.deepStrictEqual(m.place(900, 700, 200, 300, 1000, 800), { left: 700, top: 400 }, 'no room right or below: flips left and up');
  assert.deepStrictEqual(m.place(100, 50, 200, 900, 1000, 800), { left: 100, top: 4 }, 'taller than the screen: clamped to the top');
  assert.deepStrictEqual(m.place(150, 400, 200, 500, 1000, 800), { left: 150, top: 296 }, 'neither side fits: clamped at the bottom');
  assert.deepStrictEqual(m.place(10, 10, 2000, 100, 1000, 800), { left: 4, top: 10 });
});

test('submenus open right of their item, else left, else clamped', () => {
  const r = { left: 300, right: 500, top: 200, bottom: 226 };
  assert.deepStrictEqual(m.placeSub(r, 200, 100, 1000, 800), { left: 498, top: 194, flipped: false });
  assert.deepStrictEqual(m.placeSub({ ...r, left: 700, right: 900 }, 200, 100, 1000, 800), { left: 502, top: 194, flipped: true });
  assert.deepStrictEqual(m.placeSub({ ...r, top: 750, bottom: 776 }, 200, 100, 1000, 800), { left: 498, top: 696, flipped: false }, 'pushed up to fit');
  assert.strictEqual(m.placeSub({ left: 50, right: 950, top: 0, bottom: 20 }, 300, 50, 1000, 800).left, 696, 'no room either side: clamped');
});

test('placeBelow opens under an anchor, above it when only that fits', () => {
  assert.deepStrictEqual(m.placeBelow({ left: 100, top: 100, right: 200, bottom: 120 }, 300, 200, 1000, 800), { left: 100, top: 124 });
  assert.deepStrictEqual(m.placeBelow({ left: 900, top: 700, right: 980, bottom: 720 }, 300, 200, 1000, 800), { left: 692, top: 496 });
});

test('visible drops hidden items and stray separators', () => {
  const a = { label: 'A' }, b = { label: 'B', hidden: true }, c = { label: 'C' };
  assert.deepStrictEqual(m.visible(['-', a, '-', '-', b, 'sep', c, '-', { label: 'D', hidden: true }]), [a, '-', c]);
  assert.deepStrictEqual(m.visible([b, '-']), []);
  assert.deepStrictEqual(m.visible([null, {}, a]), [a], 'items without a label are no items');
});

test('keyboard steps skip separators and disabled items, wrapping', () => {
  const items = [{ label: 'Cut', disabled: true }, { label: 'Copy' }, '-', { label: 'Paste' }, { label: 'Copy special' }];
  assert.strictEqual(m.step(items, -1, 1), 1, 'first enabled');
  assert.strictEqual(m.step(items, 1, 1), 3, 'over the separator');
  assert.strictEqual(m.step(items, 4, 1), 1, 'wraps, skipping the disabled one');
  assert.strictEqual(m.step(items, 1, -1), 4, 'wraps backwards');
  assert.strictEqual(m.step(items, -1, -1), 4, 'from nothing upwards: the last');
  assert.strictEqual(m.edge(items, 1), 1);
  assert.strictEqual(m.edge(items, -1), 4);
  assert.strictEqual(m.step([{ label: 'x', disabled: true }, '-'], -1, 1), -1);
  assert.strictEqual(m.step([], -1, 1), -1);
});

test('type-ahead finds the next item by its first letter', () => {
  const items = [{ label: 'Copy' }, { label: 'Copy special' }, '-', { label: 'Go to' }, { label: 'git', disabled: true }, { label: 'Cut' }];
  assert.strictEqual(m.typeahead(items, -1, 'c'), 0);
  assert.strictEqual(m.typeahead(items, 0, 'C'), 1);
  assert.strictEqual(m.typeahead(items, 1, 'c'), 5);
  assert.strictEqual(m.typeahead(items, 5, 'c'), 0, 'wraps around');
  assert.strictEqual(m.typeahead(items, 3, 'g'), 3, 'the disabled one is skipped, back to Go To');
  assert.strictEqual(m.typeahead(items, 0, 'z'), -1);
});

test('a file that is no text: a picture for the image types GET /api/raw serves, else what it is, with its size in plain units', () => {
  const u = require('../web/editorutil.js');
  assert.deepStrictEqual(u.binaryView('/ws/docs/qa/after_overview.PNG', 79316), { kind: 'image', what: 'PNG image', size: '77 KB' });
  assert.deepStrictEqual(u.binaryView('/ws/a.jpg', 1), { kind: 'image', what: 'JPEG image', size: '1 byte' });
  assert.strictEqual(u.binaryView('/ws/logo.svg', 0).kind, 'image');
  assert.deepStrictEqual(u.binaryView('/ws/out/report.pdf', 3 * 1048576), { kind: 'binary', what: 'PDF document', size: '3 MB' });
  assert.deepStrictEqual(u.binaryView('/ws/blob.xyz', 1536), { kind: 'binary', what: 'Binary file (.xyz)', size: '2 KB' });
  assert.deepStrictEqual(u.binaryView('/ws/bin/tool', 2.5 * 1073741824), { kind: 'binary', what: 'Binary file', size: '2.5 GB' });
  assert.deepStrictEqual(['a.png', 'a.tiff', 'png', '.png'].map(u.isImage), [true, false, false, false]);
  assert.deepStrictEqual([0, 1023, 1024].map(u.sizeText), ['0 bytes', '1023 bytes', '1 KB']);
  assert.strictEqual(u.rawURL('p1', '/ws/a b.png', 's1'), '/api/raw?project=p1&path=%2Fws%2Fa+b.png&v=s1');
});
