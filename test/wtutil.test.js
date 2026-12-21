// Tests for web/wtutil.js, the generated walkthrough's pure helpers. Run with: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const w = require('../web/wtutil.js');

const feedAll = (chunks, feed = w.sseParser()) => chunks.flatMap(c => feed(c));
const ev = (type, fields = {}) => ({ type, ...fields });
const tour = (root, step, ...steps) => ({ step, steps: steps.map(([rel, lines, title]) => ({ rel, lines, title, path: rel.startsWith('/') ? rel : root + '/' + rel })) });

test('parses event stream messages, comments and fields', () => {
  const msgs = feedAll([': keepalive\n', 'data: {"type":"status"}\n\n', 'event: tool\nid: 7\ndata: a\ndata: b\n\n', 'data\n\n', 'retry: 300\n\n']);
  assert.deepStrictEqual(msgs, [
    { event: 'message', data: '{"type":"status"}', id: '' },
    { event: 'tool', data: 'a\nb', id: '7' },
    { event: 'message', data: '', id: '7' }, // the id stays until another one comes
  ]);
});

test('parses messages split anywhere across chunks, with CR, LF or CRLF line ends', () => {
  const text = 'data: {"type":"text","delta":"héllo"}\r\n\r\ndata:one\r\rdata:  two\n\n';
  const want = [{ event: 'message', data: '{"type":"text","delta":"héllo"}', id: '' }, { event: 'message', data: 'one', id: '' }, { event: 'message', data: ' two', id: '' }];
  for (let cut = 0; cut <= text.length; cut++) assert.deepStrictEqual(feedAll([text.slice(0, cut), text.slice(cut)]), want, 'cut at ' + cut);
  assert.deepStrictEqual(feedAll([...text]), want, 'one character at a time');
});

test('keeps a message without its blank line for later', () => {
  const feed = w.sseParser();
  assert.deepStrictEqual(feed('data: x\n'), []);
  assert.deepStrictEqual(feed('\n'), [{ event: 'message', data: 'x', id: '' }]);
});

test('decodes JSON events, taking a missing type from the event name', () => {
  assert.deepStrictEqual(w.parseEvent({ event: 'message', data: '{"type":"text","delta":"x"}' }), { type: 'text', delta: 'x' });
  assert.deepStrictEqual(w.parseEvent({ event: 'done', data: '{"ok":true}' }), { type: 'done', ok: true });
  for (const data of ['', 'nope', '[1]', '"s"', 'null', '{"delta":"x"}', '{"type":3}']) assert.strictEqual(w.parseEvent({ event: 'message', data }), null, data);
});

test('skips the events a dropped connection already delivered', () => {
  const job = { seen: 0 };
  let fresh = w.replayFilter(job);
  assert.deepStrictEqual([1, 2, 3].map(() => fresh()), [true, true, true]);
  fresh = w.replayFilter(job); // reconnected: the server replays 1-3, then sends 4
  assert.deepStrictEqual([1, 2, 3, 4].map(() => fresh()), [false, false, false, true]);
  assert.strictEqual(job.seen, 4);
});

test('folds status, tool, text and done events into a run', () => {
  const run = w.newRun();
  for (const e of [ev('status', { text: 'Starting claude' }), ev('status', { text: 'Starting claude' }), ev('tool', { name: 'Read', detail: 'a.go' }),
    ev('tool', { name: 'Grep', detail: 'TODO', path: 'worker', glob: '*.go' }),
    ev('text', { delta: 'Hel' }), ev('text', { delta: 'lo' }), ev('text', { delta: 3 }), ev('bogus'),
    ev('done', { ok: true, encoded: 'abc', tour: { title: 't' }, sessionId: 's1', generatedAt: '2026-10-21T17:44:17.072544Z', answer: 'Hello' }), ev('text', { delta: ' late' }),
    ev('status', { text: 'late' })]) w.fold(run, e);
  assert.deepStrictEqual(run.log, [{ kind: 'status', text: 'Starting claude' }, { kind: 'tool', name: 'Read', detail: 'a.go', path: '', glob: '' },
    { kind: 'tool', name: 'Grep', detail: 'TODO', path: 'worker', glob: '*.go' }]);
  assert.strictEqual(run.text, 'Hello');
  assert.strictEqual(run.tools, 2);
  assert.deepStrictEqual(run.done, { ok: true, error: '', lost: false, finishable: false, tour: { title: 't' }, encoded: 'abc', sessionId: 's1', generatedAt: '2026-10-21T17:44:17.072544Z', answer: 'Hello' });
});

test('records a failed or lost run', () => {
  assert.deepStrictEqual(w.fold(w.newRun(), ev('done', { ok: false, error: 'step 2: lines "90-99" out of range' })).done,
    { ok: false, error: 'step 2: lines "90-99" out of range', lost: false, finishable: false, tour: null, encoded: '', sessionId: '', generatedAt: '', answer: null });
  assert.strictEqual(w.fold(w.newRun(), ev('done', { lost: true })).done.lost, true);
  assert.strictEqual(w.fold(w.newRun(), ev('done', { ok: 'yes' })).done.ok, false);
  // a run its time limit cut off, which Finish Now can finish
  assert.strictEqual(w.fold(w.newRun(), ev('done', { ok: false, error: 'claude did not finish within 20m0s', finishable: true })).done.finishable, true);
  assert.strictEqual(w.fold(w.newRun(), ev('done', { finishable: 'yes' })).done.finishable, false);
});

test('keeps the newest progress lines only', () => {
  const run = w.newRun();
  for (let i = 0; i < w.LOG_MAX + 5; i++) w.fold(run, ev('tool', { name: 'Read', detail: 'f' + i }));
  assert.strictEqual(run.log.length, w.LOG_MAX);
  assert.strictEqual(run.dropped, 5);
  assert.strictEqual(run.log[0].detail, 'f5');
});

test('says what a tool call does, with paths relative to the project', () => {
  const root = '/h/ws/ABC-1';
  for (const [name, detail, want] of [
    ['Read', '/h/ws/ABC-1/worker/server/x.go', 'Reading worker/server/x.go'],
    ['Read', { file_path: '/h/ws/ABC-1/a.go', limit: 20 }, 'Reading a.go'],
    ['Read', '', 'Reading a file'],
    ['Grep', 'func handle', 'Searching for “func handle”'],
    ['Grep', { pattern: 'TODO', path: '/h/ws/ABC-1/x' }, 'Searching for “TODO”'],
    ['Glob', '**/*_test.go', 'Finding files matching **/*_test.go'],
    ['Bash', 'git -C /h/ws/ABC-1/worker diff\n  origin/main', 'Running git -C worker diff origin/main'],
    ['Bash', 'git -C /h/ws/ABC-1 diff --stat', 'Running git -C . diff --stat'],
    ['Bash', 'cd "/h/ws/ABC-1" && ls /h/ws/ABC-10', 'Running cd "." && ls /h/ws/ABC-10'],
    ['LS', '/h/ws/ABC-1', 'Listing .'],
    ['Read', '/h/ws/ABC-1.bak/x', 'Reading /h/ws/ABC-1.bak/x'],
    ['WebFetch', 'https://x.test/a', 'WebFetch: https://x.test/a'],
    ['Skill', 'acme-observability:logs', 'Loading the skill acme-observability:logs'],
    ['Skill', { skill: 'acme-standards:styleguide', args: 'api' }, 'Loading the skill acme-standards:styleguide'],
    ['Skill', '', 'Loading a skill'],
    ['', '', 'Working'],
  ]) assert.strictEqual(w.toolLine(name, detail, root), want, JSON.stringify([name, detail]));
  assert.strictEqual(w.toolLine('Read', 'x/'.repeat(200)).length, 140 + 'Reading '.length);
  assert.ok(w.toolLine('Read', 'x/'.repeat(200)).endsWith('…'));
});

test('says what an MCP tool\'s call asks, on which server of which plugin', () => {
  const root = '/h/ws/ABC-1';
  for (const [name, detail, want] of [
    ['mcp__plugin_acme-observability_logs__search', 'error 502 api', 'search on logs (acme-observability): “error 502 api”'],
    ['mcp__plugin_acme-observability_logs-stage__search', 'error  502\n api', 'search on logs-stage (acme-observability): “error 502 api”'],
    ['mcp__plugin_acme-observability_logs__search', '', 'search on logs (acme-observability)'], // a call recorded before its detail was kept
    ['mcp__plugin_acme-observability_logs__search', undefined, 'search on logs (acme-observability)'],
    ['mcp__plugin_acme-tracker_acme-tracker__get_issue', 'PROJ-123', 'get_issue on acme-tracker: “PROJ-123”'],
    ['mcp__tracker__get_issue', 'PROJ-123', 'get_issue on tracker: “PROJ-123”'],
    ['mcp__files__read_file', '/h/ws/ABC-1/api/main.go', 'read_file on files: “api/main.go”'],
    ['mcp__plugin_acme-observability_logs__search', { index: 'logs-*', query: 'error 502 api', size: 50 }, 'search on logs (acme-observability): “error 502 api”'],
    ['mcp__tracker__search', { limit: 20, jql: 'project = PROJ', q: 'x' }, 'search on tracker: “project = PROJ”'],
    ['mcp__db__run', { sql: 'SELECT id\n  FROM agents' }, 'run on db: “SELECT id FROM agents”'],
    ['mcp__github__get_pull', { owner: 'acme', repo: 'api', number: 175 }, 'get_pull on github: “175”'],
    ['mcp__chat__thread', { verbose: true, body: 'é'.repeat(81), filter: { a: 'b' }, channel: 'C123', ts: '1700000000.000100' }, 'thread on chat: “C123”'],
    ['mcp__chat__thread', { title: 'é'.repeat(80) }, `thread on chat: “${'é'.repeat(80)}”`],
    ['mcp__logs__search', { query: { match: { message: '502' } } }, 'search on logs'],
    ['mcp__logs__search', {}, 'search on logs'],
    ['mcp____x', 'y', 'mcp____x: y'],
    ['mcp__x', 'y', 'mcp__x: y'],
  ]) assert.strictEqual(w.toolLine(name, detail, root), want, JSON.stringify([name, detail]));
  const long = w.toolLine('mcp__db__run', 'SELECT ' + 'x, '.repeat(100));
  assert.ok(long.startsWith('run on db: “SELECT x, ') && long.endsWith('…”'), long);
  assert.strictEqual(long.length, 'run on db: “”'.length + 140);
  assert.deepStrictEqual(w.mcpTool('mcp__plugin_acme-observability_logs_stage__search'), { tool: 'search', server: 'logs_stage', plugin: 'acme-observability' });
  assert.deepStrictEqual(w.mcpTool('mcp__logs__search__all'), { tool: 'search__all', server: 'logs', plugin: '' });
  assert.strictEqual(w.mcpTool('Read'), null);
  assert.strictEqual(w.mcpDetail('query'), '');
  assert.strictEqual(w.mcpDetail({ query: '  ', limit: 20 }), '20');
});

test('says what a read through Workbench\'s gate reads, never the gate\'s path', () => {
  const root = '/h/ws/ABC-1';
  for (const [detail, want] of [
    ['/opt/workbench/bin/workbench agent-read twg jira workitem get PROJ-123 --fields summary,status', 'Reading Jira: jira workitem get PROJ-123 --fields summary,status'],
    ['/opt/workbench/bin/workbench agent-read gh pr view 175 -R acme/api', 'Reading GitHub: pr view 175 -R acme/api'],
    ['~/.local/bin/workbench  agent-read\ttwg jira workitem query --jql \'project = PROJ\'\n -n 20', 'Reading Jira: jira workitem query --jql \'project = PROJ\' -n 20'],
    ['"/opt/my tools/workbench" agent-read gh search prs \'is:open author:@me\'', 'Reading GitHub: search prs \'is:open author:@me\''],
    ['/opt/workbench/bin/workbench agent-read twg whoami', 'Reading Jira: whoami'],
    ['/opt/workbench/bin/workbench agent-read gh', 'Reading GitHub'],
    [{ command: '/opt/workbench/bin/workbench agent-read gh pr checks 9 -R acme/web', description: 'Checks' }, 'Reading GitHub: pr checks 9 -R acme/web'],
    // anything else runs as any command does
    ['/opt/workbench/bin/workbench agent-read curl https://x.test', 'Running /opt/workbench/bin/workbench agent-read curl https://x.test'],
    ['/opt/workbench/bin/workbench agent-read twgx whoami', 'Running /opt/workbench/bin/workbench agent-read twgx whoami'],
    ['cd /h/ws/ABC-1 && /opt/workbench/bin/workbench agent-read gh pr view 1', 'Running cd . && /opt/workbench/bin/workbench agent-read gh pr view 1'],
    ['gh pr view 175 -R acme/api', 'Running gh pr view 175 -R acme/api'],
    ['agent-read twg whoami', 'Running agent-read twg whoami'],
  ]) assert.strictEqual(w.toolLine('Bash', detail, root), want, JSON.stringify(detail));
  assert.strictEqual(w.toolLine('Read', '/opt/workbench/bin/workbench agent-read gh pr view 1'), 'Reading /opt/workbench/bin/workbench agent-read gh pr view 1', 'a Bash call alone');
  const long = w.toolLine('Bash', '/opt/workbench/bin/workbench agent-read twg jira workitem search ' + 'word '.repeat(60));
  assert.ok(long.startsWith('Reading Jira: jira workitem search word') && long.endsWith('…'), long);
  assert.strictEqual(long.length, 'Reading Jira: '.length + 140);
});

test('says where a search looked: its glob and its path, the project root left out', () => {
  const root = '/h/ws/ABC-1';
  for (const [name, detail, where, want] of [
    ['Grep', 'handleRequest', { path: '', glob: '*.md' }, 'Searching for “handleRequest” in *.md files'],
    ['Grep', 'TODO', { path: 'worker/server', glob: '*.go' }, 'Searching for “TODO” in *.go files under worker/server'],
    ['Grep', 'TODO', { path: 'worker', glob: '' }, 'Searching for “TODO” in worker'],
    ['Grep', 'TODO', { path: '/h/ws/ABC-1', glob: '' }, 'Searching for “TODO”'],
    ['Grep', 'TODO', { path: '/h/ws/ABC-1/web', glob: '*.{js,css}' }, 'Searching for “TODO” in *.{js,css} files under web'],
    ['Grep', 'x+', { path: '/elsewhere' }, 'Searching for “x+” in /elsewhere'],
    ['Grep', '', { glob: '*.md' }, 'Searching in *.md files'],
    ['Glob', '**/*.go', { path: 'worker' }, 'Finding files matching **/*.go in worker'],
    ['Read', 'a.go', { path: 'worker', glob: '*.go' }, 'Reading a.go'],
    ['Grep', 'TODO', null, 'Searching for “TODO”'],
  ]) assert.strictEqual(w.toolLine(name, detail, root, where), want, JSON.stringify([name, detail, where]));
});

test('sums up the tool calls of an answer', () => {
  const log = [['Read', 'a.go'], ['Read', 'a.go'], ['Read', 'b.go'], ['Grep', 'x'], ['Glob', '*.go'], ['Bash', 'git log'], ['Task', 'y']].map(([name, detail]) => ({ kind: 'tool', name, detail }));
  assert.strictEqual(w.toolSummary([...log, { kind: 'status', text: 's' }]), 'Read 2 files, searched twice, ran 1 command, used 1 other tool');
  assert.strictEqual(w.toolSummary([{ kind: 'tool', name: 'Grep', detail: 'x' }]), 'Searched once');
  assert.strictEqual(w.toolSummary(['Grep', 'Glob', 'LS'].map(name => ({ kind: 'tool', name, detail: 'x' }))), 'Searched 3 times');
  assert.strictEqual(w.toolSummary([]), '');
  assert.strictEqual(w.toolSummary(null), '');
});

test('sums up the reads of Jira and GitHub, the skills loaded and the MCP tools queried', () => {
  const gate = '/opt/workbench/bin/workbench agent-read ';
  const log = [
    ['Skill', 'acme-observability:logs'], ['Skill', 'acme-observability:logs'], ['Skill', 'acme-standards:styleguide'],
    ['mcp__plugin_acme-observability_logs__search', 'error 502'], ['mcp__plugin_acme-observability_logs__search', 'timeout'],
    ['mcp__plugin_acme-observability_logs-stage__search', 'error 502'], ['mcp__tracker__get_issue', 'PROJ-123'],
    ['Bash', gate + 'twg jira workitem get PROJ-123'], ['Bash', '~/.local/bin/workbench agent-read twg jira workitem search \'502\''],
    ['Bash', gate + 'gh pr view 175 -R acme/api'], ['Bash', 'git log -3'], ['Read', 'a.go'], ['Grep', 'x'], ['WebFetch', 'https://x.test'],
  ].map(([name, detail]) => ({ kind: 'tool', name, detail }));
  assert.strictEqual(w.toolSummary(log), 'Read 1 file, searched once, read Jira twice, read GitHub once, loaded 2 skills, queried 3 tools, ran 1 command, used 1 other tool');
  assert.strictEqual(w.toolSummary(log.filter(l => l.name.startsWith('mcp__'))), 'Queried 3 tools');
  assert.strictEqual(w.toolSummary([log[0]]), 'Loaded 1 skill');
  assert.strictEqual(w.toolSummary([log[3]]), 'Queried 1 tool');
  assert.strictEqual(w.toolSummary([log[9], log[9], log[9]]), 'Read GitHub 3 times');
  assert.strictEqual(w.toolSummary([log[7]]), 'Read Jira once');
});

test('shows what the model says outside its code fences', () => {
  assert.deepStrictEqual(w.narration(''), { line: '', writing: false });
  assert.deepStrictEqual(w.narration('Looking at the diff.\n\nThe change adds a handler.\n'), { line: 'The change adds a handler.', writing: false });
  assert.deepStrictEqual(w.narration('Here it is:\n```json\n{"title": "x",'), { line: 'Here it is:', writing: true });
  assert.deepStrictEqual(w.narration('Here:\n```json\n{}\n```\nFixed step 2:\n```json\n{'), { line: 'Fixed step 2:', writing: true });
  assert.deepStrictEqual(w.narration('Here:\n```json\n{}\n```\n'), { line: 'Here:', writing: false });
  assert.deepStrictEqual(w.narration('Here:\n```json\n{}\n```\nDone.'), { line: 'Done.', writing: false });
  assert.strictEqual(w.narration('x'.repeat(500)).line.length, 240);
});

test('closes a code fence a streaming answer left open', () => {
  assert.strictEqual(w.closeFence('a\n```go\nfunc x() {'), 'a\n```go\nfunc x() {\n```');
  assert.strictEqual(w.closeFence('a\n```go\nx\n```\n'), 'a\n```go\nx\n```\n');
  assert.strictEqual(w.closeFence(''), '');
});

test('formats elapsed time', () => {
  assert.strictEqual(w.elapsed(0), '0:00');
  assert.strictEqual(w.elapsed(61500), '1:01');
  assert.strictEqual(w.elapsed(-5), '0:00');
  assert.strictEqual(w.elapsed(3600000), '60:00');
});

test('finds file:line references in answer text', () => {
  const refs = text => w.findRefs(text).map(r => [text.slice(r.start, r.end), r.target]);
  assert.deepStrictEqual(refs('See worker/server/x.go:42 and (main.go:7-12).'), [['worker/server/x.go:42', 'worker/server/x.go:42'], ['main.go:7-12', 'main.go:7-12']]);
  assert.deepStrictEqual(refs('x.go:3, ./a/b.ts:9:4; /abs/y.go:1 and ../up/z.go:5'), [['x.go:3', 'x.go:3'], ['./a/b.ts:9:4', './a/b.ts:9'], ['/abs/y.go:1', '/abs/y.go:1'], ['../up/z.go:5', '../up/z.go:5']]);
  assert.deepStrictEqual(refs('handler_test.go#L10-L20 then a.go:30–34'), [['handler_test.go#L10-L20', 'handler_test.go:10-20'], ['a.go:30–34', 'a.go:30-34']]);
  assert.deepStrictEqual(refs('.github/workflows/ci.yml:8'), [['.github/workflows/ci.yml:8', '.github/workflows/ci.yml:8']]);
  assert.deepStrictEqual(refs('a.go:9-3'), [['a.go:9-3', 'a.go:9']]);
  for (const text of ['localhost:7878', '127.0.0.1:7878', 'http://x.test:80/a', 'x.go:0', 'x.go:12abc', 'x.go:', 'file.go line 3', 'v1.2:3', 'a.go:12/b', 'abc.go:1x']) {
    assert.deepStrictEqual(refs(text), [], text);
  }
});

test('normalizes . and .. in paths', () => {
  assert.strictEqual(w.normPath('/a/b/../c/./d'), '/a/c/d');
  assert.strictEqual(w.normPath('/a/../../b'), '/b');
  assert.strictEqual(w.normPath('a/../../b'), '../b');
  assert.strictEqual(w.normPath('/a//b/'), '/a/b');
});

test('resolves code link targets like walkthrough notes do', () => {
  const ctx = { root: '/h/p', stepPath: '/h/p/server/x.go' };
  for (const [target, want] of [
    ['L42', { path: '/h/p/server/x.go', a: 41, b: 41 }],
    ['L42-L50', { path: '/h/p/server/x.go', a: 41, b: 49 }],
    ['42', { path: '/h/p/server/x.go', a: 41, b: 41 }],
    ['worker/a.go:3', { path: '/h/p/worker/a.go', a: 2, b: 2 }],
    ['./worker/a.go:3-1', { path: '/h/p/worker/a.go', a: 2, b: 2 }],
    ['x_test.go:5', { path: '/h/p/server/x_test.go', a: 4, b: 4 }],
    ['/abs/y.go:7', { path: '/abs/y.go', a: 6, b: 6 }],
    ['../lib/z.go:2', { path: '/h/lib/z.go', a: 1, b: 1 }],
  ]) assert.deepStrictEqual(w.resolveRef(target, ctx), want, target);
  assert.deepStrictEqual(w.resolveRef('main.go:3', { root: '/h/p/' }), { path: '/h/p/main.go', a: 2, b: 2 });
  assert.strictEqual(w.resolveRef('L5', { root: '/h/p' }), null);
  assert.strictEqual(w.resolveRef('a/b.go:5', {}), null);
  for (const bad of ['', 'x', 'L0', 'a.go:x', null]) assert.strictEqual(w.resolveRef(bad, ctx), null, String(bad));
});

test('lists both places a bare file name may mean: next to the step file, then the project root', () => {
  const ctx = { root: '/h/p', stepPath: '/h/p/server/x.go' };
  assert.deepStrictEqual(w.resolveRefs('main.go:8', ctx), [{ path: '/h/p/server/main.go', a: 7, b: 7 }, { path: '/h/p/main.go', a: 7, b: 7 }]);
  assert.deepStrictEqual(w.resolveRefs('main.go:8', { root: '/h/p', stepPath: '/h/p/main.go' }), [{ path: '/h/p/main.go', a: 7, b: 7 }]);
  assert.deepStrictEqual(w.resolveRefs('main.go:8', { stepPath: '/h/p/server/x.go' }), [{ path: '/h/p/server/main.go', a: 7, b: 7 }]);
  assert.deepStrictEqual(w.resolveRefs('worker/a.go:3', ctx), [{ path: '/h/p/worker/a.go', a: 2, b: 2 }]);
  assert.deepStrictEqual(w.resolveRefs('L3', ctx), [{ path: '/h/p/server/x.go', a: 2, b: 2 }]);
  assert.deepStrictEqual(w.resolveRefs('nope', ctx), []);
});

test('tells whether the shown walkthrough is about a project', () => {
  const t = tour('/h/p', 0, ['a.go', '1-3', 'A'], ['/h/other/b.go', '2', 'B']);
  assert.strictEqual(w.belongs(t, '/h/p'), true);
  assert.strictEqual(w.belongs(t, '/h/p/'), true);
  assert.strictEqual(w.belongs(t, '/h/other'), true);
  assert.strictEqual(w.belongs(t, '/h/pp'), false);
  assert.strictEqual(w.belongs(null, '/h/p'), false);
  assert.strictEqual(w.belongs({ steps: [{ path: null }] }, '/h/p'), false);
  assert.strictEqual(w.belongs(t, ''), false);
});

test('attaches the shown step to a question', () => {
  const t = tour('/h/p', 1, ['a.go', '1-3', 'Setup'], ['server/x.go', '10-40,52', 'The handler']);
  assert.deepStrictEqual(w.stepContext(t), { index: 1, title: 'The handler', file: 'server/x.go', lines: '10-40,52' });
  assert.deepStrictEqual(w.stepContext({ ...t, step: 9 }), { index: 1, title: 'The handler', file: 'server/x.go', lines: '10-40,52' });
  assert.deepStrictEqual(w.stepContext({ step: 0, steps: [{}] }), { index: 0, title: '', file: '', lines: '' });
  assert.strictEqual(w.stepContext(null), null);
  assert.strictEqual(w.stepContext({ step: 0, steps: [] }), null);
});

test('reads job ids, walkthroughs and errors out of responses', () => {
  assert.strictEqual(w.jobId({ job: 'j1' }), 'j1');
  assert.strictEqual(w.jobId({ job: { id: 'j2', running: true } }), 'j2');
  assert.strictEqual(w.jobId({}), '');
  assert.strictEqual(w.jobId(null), '');
  const cur = { tour: { title: 't' }, encoded: 'e', stale: false, sessionId: 's' };
  assert.strictEqual(w.currentOf(cur), cur);
  assert.strictEqual(w.currentOf({ current: cur }), cur);
  assert.strictEqual(w.currentOf({}), null);
  assert.strictEqual(w.currentOf({ current: { encoded: '' } }), null);
  assert.strictEqual(w.currentOf(null), null);
  assert.strictEqual(w.errorText({ status: 409, json: { error: 'no walkthrough conversation' }, text: '{}' }), 'no walkthrough conversation');
  assert.strictEqual(w.errorText({ status: 500, json: null, text: 'boom\n' }), 'boom');
  assert.strictEqual(w.errorText({ status: 502, json: null, text: '' }), 'HTTP 502');
  assert.strictEqual(w.errorText(null), 'request failed');
});

test('remembers the last questions and answers of a chat', () => {
  const msgs = Array.from({ length: 35 }, (_, i) => ({ q: 'q' + i, a: 'a' + i, state: 'done', extra: 1 }));
  const kept = w.keepChat(msgs);
  assert.strictEqual(kept.length, 30);
  assert.deepStrictEqual(kept[0], { q: 'q5', step: null, stepPath: '', a: 'a5', state: 'done', error: '', job: '', tools: '' });
  const live = w.keepChat([{ q: 'x', a: 'y'.repeat(70000), state: 'streaming', job: 'j9', step: { index: 2 } }, null, { a: 'no question' }, { q: 'z', state: 'weird' }]);
  assert.deepStrictEqual(live.map(m => [m.state, m.job, m.a.length, m.step]), [['streaming', 'j9', 65536, { index: 2 }], ['done', '', 0, null]]);
  assert.deepStrictEqual(w.keepChat('junk'), []);
});

test('keeps a chat with its conversation, also under the new id an answer continued it under', () => {
  const kept = { session: 's1', walk: '2026-10-16T10:00:00.123456789Z' };
  assert.strictEqual(w.sameConversation(kept, { sessionId: 's1', generatedAt: kept.walk }), true);
  assert.strictEqual(w.sameConversation(kept, { sessionId: 's2', generatedAt: kept.walk }), true); // moved
  assert.strictEqual(w.sameConversation(kept, { sessionId: 's3', generatedAt: '2026-10-16T11:00:00Z' }), false); // regenerated
  assert.strictEqual(w.sameConversation({ session: 's1', walk: '' }, { sessionId: 's1', generatedAt: kept.walk }), true); // saved before walk was kept
  assert.strictEqual(w.sameConversation({ session: 's1', walk: '' }, { sessionId: 's2', generatedAt: '' }), false);
  assert.strictEqual(w.sameConversation({ session: 's1' }, null), false);
});

test('offers each agent its models, by name or custom, and names its default', () => {
  assert.deepStrictEqual(w.AGENTS, ['claude', 'codex']);
  assert.deepStrictEqual(w.modelsOf('claude').map(m => [m.id, m.label]), [['claude-opus-5-5', 'Opus 5.5'], ['claude-fable-5-1', 'Fable 5.1'],
    ['claude-sonnet-5-5', 'Sonnet 5.5'], ['claude-haiku-5-5', 'Haiku 5.5']]);
  assert.deepStrictEqual(w.modelsOf('codex'), []);
  assert.deepStrictEqual(w.modelsOf('gpt'), w.modelsOf('claude'));
  assert.deepStrictEqual(w.effortsOf('codex'), ['low', 'medium', 'high', 'xhigh', 'max', 'ultra']);
  assert.deepStrictEqual(w.effortsOf('claude'), ['low', 'medium', 'high', 'xhigh', 'max']);
  assert.deepStrictEqual([' gpt-6-astra ', 'opus[1m]', '', 'a b', '--dangerously-skip-permissions', 'x'.repeat(65), 7, null].map(w.modelOf),
    ['gpt-6-astra', 'opus[1m]', '', '', '', '', '', '']);
  assert.deepStrictEqual([w.modelLabel('claude', 'claude-opus-5-5'), w.modelLabel('claude', 'my-model'), w.modelLabel('claude', ''),
    w.modelLabel('codex', '', 'gpt-6-astra'), w.modelLabel('claude', '', 'claude-fable-5-1')],
  ['Opus 5.5', 'my-model', 'Default', 'Default (gpt-6-astra)', 'Default (Fable 5.1)']);
  assert.deepStrictEqual(w.modelChoices('claude', 'claude-sonnet-5-5').map(c => [c.id, c.label, c.on]), [['', 'Default', false],
    ['claude-opus-5-5', 'Opus 5.5', false], ['claude-fable-5-1', 'Fable 5.1', false], ['claude-sonnet-5-5', 'Sonnet 5.5', true], ['claude-haiku-5-5', 'Haiku 5.5', false]]);
  assert.deepStrictEqual(w.modelChoices('codex', '', 'gpt-6-astra'), [{ id: '', label: 'Default (gpt-6-astra)', on: true }]);
  assert.deepStrictEqual(w.modelChoices('codex', 'gpt-6-mini'), [{ id: '', label: 'Default', on: false }, { id: 'gpt-6-mini', label: 'gpt-6-mini', sub: 'custom', on: true }]);
});

test('names what writes a walkthrough, a model offered by name standing for its agent', () => {
  assert.strictEqual(w.runLabel({ agent: 'claude', model: 'claude-opus-5-5', effort: 'high' }), 'Opus 5.5 · high');
  assert.strictEqual(w.runLabel({ agent: 'codex', effort: 'xhigh' }), 'Codex · xhigh');
  assert.strictEqual(w.runLabel({ agent: 'codex', model: 'gpt-6-mini', effort: 'ultra' }), 'Codex · gpt-6-mini · ultra');
  assert.strictEqual(w.runLabel({ agent: 'claude', model: 'my-model' }), 'Claude · my-model');
  assert.strictEqual(w.runLabel({}), 'Claude');
  assert.strictEqual(w.runLabel({ agent: 'claude', effort: 'ultra' }), 'Claude', 'an effort claude does not take');
  assert.deepStrictEqual(w.runOf({ agent: 'gemini', model: 'a b', effort: 'max' }), { agent: 'claude', model: '', effort: 'max' });
});

test('keeps what the viewer generates walkthroughs with, each agent its own model and effort', () => {
  const none = { agent: 'claude', claude: { model: '', effort: '' }, codex: { model: '', effort: '' } };
  assert.deepStrictEqual(w.walkSettings(null), none);
  assert.deepStrictEqual(w.walkSettings('junk'), none);
  assert.deepStrictEqual(w.walkSettings({ agent: 'codex', claude: { model: 'claude-opus-5-5', effort: 'ultra' }, codex: { model: ' gpt-6 ', effort: 'ultra' } }),
    { agent: 'codex', claude: { model: 'claude-opus-5-5', effort: '' }, codex: { model: 'gpt-6', effort: 'ultra' } });
  let s = w.pickWalk(null, { model: 'claude-fable-5-1' });
  s = w.pickWalk(s, { effort: 'max' });
  assert.deepStrictEqual(w.walkPick(s), { agent: 'claude', model: 'claude-fable-5-1', effort: 'max' });
  s = w.pickWalk(s, { agent: 'codex' });
  assert.deepStrictEqual(w.walkPick(s), { agent: 'codex', model: '', effort: '' });
  s = w.pickWalk(s, { effort: 'ultra', model: '-x' });
  assert.deepStrictEqual(w.walkPick(s), { agent: 'codex', model: '', effort: 'ultra' });
  s = w.pickWalk(JSON.parse(JSON.stringify(s)), { agent: 'claude' }); // as kept in localStorage
  assert.deepStrictEqual(w.walkPick(s), { agent: 'claude', model: 'claude-fable-5-1', effort: 'max' }, 'claude keeps its picks');
  assert.deepStrictEqual(w.pickWalk(s, { effort: 'ultra' }).claude.effort, '');
});

test('reads what each agent\'s default model runs', () => {
  assert.deepStrictEqual(w.modelDefaults({ claude: { models: [], own: '', agent: 'claude-opus-5-5' }, codex: { own: 'gpt-6-astra', agent: 'rm -rf' } }),
    { claude: { own: '', agent: 'claude-opus-5-5' }, codex: { own: 'gpt-6-astra', agent: '' } });
  assert.deepStrictEqual(w.modelDefaults(null), { claude: { own: '', agent: '' }, codex: { own: '', agent: '' } });
});

test('takes the code a link of an answer or a note names, and nothing else', () => {
  for (const [href, want] of [
    ['L42', 'L42'], ['L40-L52', 'L40-L52'], ['main.go:12', 'main.go:12'], ['api/auth/refresh.go:12-23', 'api/auth/refresh.go:12-23'], ['x.go#L10-L20', 'x.go:10-20'],
    ['https://example.com/a.go:3', ''], ['api/auth/refresh.go', ''], ['see main.go:12', ''], ['', ''],
  ]) assert.strictEqual(w.codeTarget(href), want, href);
});

test('writes a walkthrough of code again of the same answer, and names what it tours', () => {
  const code = { mode: 'code', conversation: 'c1', answer: 'm4', topic: 'How does a token refresh reach the worker?', encoded: 'x' };
  assert.deepStrictEqual(w.walkTarget(code), { mode: 'code', conversation: 'c1', answer: 'm4', topic: 'How does a token refresh reach the worker?' });
  assert.deepStrictEqual(w.walkTarget({ encoded: 'x' }), {}, 'a walkthrough of the changes');
  assert.deepStrictEqual(w.walkTarget(null), {});
  assert.strictEqual(w.walkAbout(code), 'the answer to “How does a token refresh reach the worker?”');
  assert.strictEqual(w.walkAbout({ mode: 'code', conversation: 'c1' }), 'an answer');
  assert.strictEqual(w.walkAbout({ encoded: 'x' }), '');
});

test('names a walkthrough to the routes by what it is of, whatever its topic', () => {
  const code = { mode: 'code', conversation: 'c1', answer: 'm4', topic: 'How?', encoded: 'x' };
  assert.deepStrictEqual(w.walkQuery(code), { mode: 'code', conversation: 'c1', answer: 'm4' });
  assert.deepStrictEqual(w.walkQuery({ encoded: 'x', sessionId: 's' }), {}, 'the walkthrough of the changes');
  assert.deepStrictEqual(w.walkQuery(null), {});
  assert.strictEqual(w.sameWalk(code, { mode: 'code', conversation: 'c1', answer: 'm4', topic: 'Another title' }), true);
  assert.strictEqual(w.sameWalk(code, { ...code, answer: 'm2' }), false, 'another answer of the chat');
  assert.strictEqual(w.sameWalk(code, {}), false);
  assert.strictEqual(w.sameWalk({}, { encoded: 'y' }), true, 'both of the changes');
});

test('keeps a chat per walkthrough, and the one chat kept before', () => {
  const talks = [{ session: 's1', walk: '2026-10-21T09:00:00Z', msgs: [{ q: 'Why?' }] }, { session: 's2', walk: 'w2', msgs: 'junk' }, { session: '', msgs: [{ q: 'lost' }] }, null];
  assert.deepStrictEqual(w.talksOf({ talks }), [{ session: 's1', walk: '2026-10-21T09:00:00Z', msgs: [{ q: 'Why?' }] }, { session: 's2', walk: 'w2', msgs: [] }]);
  assert.deepStrictEqual(w.talksOf({ session: 's0', walk: 'w0', msgs: [{ q: 'Old?' }] }), [{ session: 's0', walk: 'w0', msgs: [{ q: 'Old?' }] }], 'a chat kept before');
  assert.deepStrictEqual(w.talksOf(null), []);
  assert.deepStrictEqual(w.talksOf({ session: '', msgs: [] }), [], 'no conversation yet');
});

test('follows the generation the server says runs, when it writes the walkthrough shown', () => {
  const code = { mode: 'code', conversation: 'c1', answer: 'm4', topic: 'How?' };
  assert.deepStrictEqual(w.runningOf({ running: { job: 'j1', kind: 'generate' } }, {}), { id: 'j1', target: {} }, 'alone, before the first walkthrough');
  assert.deepStrictEqual(w.runningOf({ encoded: 'x', running: { job: 'j2', kind: 'generate' } }, { encoded: 'x' }), { id: 'j2', target: {} }, 'beside the one there');
  assert.deepStrictEqual(w.runningOf({ running: { job: 'j3', kind: 'generate', ...code, topic: 'How now?' } }, code), { id: 'j3', target: { ...code, topic: 'How now?' } });
  assert.strictEqual(w.runningOf({ running: { job: 'j1', kind: 'generate' } }, code), null, 'of another walkthrough');
  assert.strictEqual(w.runningOf({ running: { job: 'j3', kind: 'generate', ...code } }, {}), null, 'of an answer\'s code');
  assert.strictEqual(w.runningOf({ running: { job: 'j4', kind: 'ask' } }, {}), null, 'a question');
  assert.strictEqual(w.runningOf({ running: { kind: 'generate' } }, {}), null);
  assert.strictEqual(w.runningOf({ encoded: 'x' }, {}), null);
  assert.strictEqual(w.runningOf(null, {}), null);
});

// ---- the Walkthrough pane (D39)

const paneTour = (step, seen = []) => ({ title: 'How Export CSV reaches the invoices', step, visited: new Set(seen),
  steps: [{ rel: 'web/src/ExportButton.tsx', lines: '7' }, { rel: 'web/src/api.ts', lines: '23-24' }, { rel: 'api/main.go', lines: '12' }, { rel: '', lines: '' }] });

test('a step row says its file and lines, and its pin its state', () => {
  const t = paneTour(1, [0, 1]);
  assert.deepStrictEqual(t.steps.map(w.stepLoc), ['ExportButton.tsx:7', 'api.ts:23-24', 'main.go:12', '']);
  assert.deepStrictEqual(t.steps.map((_, i) => w.stepState(t, i)), ['ok', 'on', '', '']);
  assert.strictEqual(w.stepState(null, 0), '');
  assert.strictEqual(w.stepLoc({ file: 'app/main.go' }), 'main.go');
});

test('the pane head says the title, n of m, and which of ‹ › has a step', () => {
  assert.deepStrictEqual(w.headModel(paneTour(1)), { title: 'How Export CSV reaches the invoices', pos: '2 of 4', prev: true, next: true, prevTip: 'Previous step · 1 of 4 (K, Shift+F8)', nextTip: 'Next step · 3 of 4 (J, F8)', label: 'Step 2 of 4' });
  assert.deepStrictEqual(w.headModel(paneTour(0)), { title: 'How Export CSV reaches the invoices', pos: '1 of 4', prev: false, next: true, prevTip: 'First step', nextTip: 'Next step · 2 of 4 (J, F8)', label: 'Step 1 of 4' });
  assert.deepStrictEqual(w.headModel(paneTour(3)), { title: 'How Export CSV reaches the invoices', pos: '4 of 4', prev: true, next: false, prevTip: 'Previous step · 3 of 4 (K, Shift+F8)', nextTip: 'Last step', label: 'Step 4 of 4' });
  assert.deepStrictEqual(w.headModel({ title: ' ', step: 9, steps: [{}] }), { title: 'Walkthrough', pos: '1 of 1', prev: false, next: false, prevTip: 'First step', nextTip: 'Last step', label: 'Step 1 of 1' });
  assert.deepStrictEqual(w.headModel(null), { title: 'Walkthrough', pos: '', prev: false, next: false, prevTip: '', nextTip: '', label: '' });

test('the head\'s chevrons name the step they go to', () => {
  for (const [step, want] of [
    [1, { prev: true, next: true, prevTip: 'Previous step · 1 of 4 (K, Shift+F8)', nextTip: 'Next step · 3 of 4 (J, F8)', label: 'Step 2 of 4' }],
    [0, { prev: false, next: true, prevTip: 'First step', nextTip: 'Next step · 2 of 4 (J, F8)', label: 'Step 1 of 4' }],
    [3, { prev: true, next: false, prevTip: 'Previous step · 3 of 4 (K, Shift+F8)', nextTip: 'Last step', label: 'Step 4 of 4' }],
  ]) {
    const m = w.headModel({ title: 'T', step, steps: [1, 2, 3, 4] });
    assert.deepStrictEqual({ prev: m.prev, next: m.next, prevTip: m.prevTip, nextTip: m.nextTip, label: m.label }, want, String(step));
  }
});
  // the note in the editor: Back and Next always there (off at the ends), Ask only with a conversation
  const ids = m => m.buttons.map(b => [b.id, b.key, b.on]);
  assert.deepStrictEqual([w.noteModel(paneTour(1)).pos, ids(w.noteModel(paneTour(1)))], ['2 of 4', [['back', 'K', true], ['next', 'J', true]]]);
  assert.deepStrictEqual(ids(w.noteModel(paneTour(0), { ask: true })), [['back', 'K', false], ['next', 'J', true], ['ask', 'C', true]]);
  assert.deepStrictEqual(ids(w.noteModel(paneTour(3))), [['back', 'K', true], ['next', 'J', false]]);
});

test('a click or Enter on a step moves the editor there; J and K step; Esc leaves', () => {
  const at = { step: 1, n: 4 };
  const cases = [
    ['click', 2, at, { go: 2 }],
    ['click', 1, at, { go: 1 }],
    ['enter', 2, at, { go: 2, focus: true }],
    ['click', 9, at, {}],
    ['click', -1, at, {}],
    ['next', -1, at, { go: 2 }],
    ['prev', -1, at, { go: 0 }],
    ['next', -1, { step: 3, n: 4 }, {}],
    ['prev', -1, { step: 0, n: 4 }, {}],
    ['close', -1, at, { leave: true }],
    ['next', -1, { step: 0, n: 0 }, {}],
  ];
  for (const [how, i, state, want] of cases) assert.deepStrictEqual(w.stepAct(state, how, i), want, `${how} ${i} on ${JSON.stringify(state)}`);
});

test('the pane keeps one short line of a note: its first sentence, plain, cut with …', () => {
  const cases = [
    ['**exportUrl** builds the address from the filters that were applied, not the ones being picked.\n\nIt reuses `listQuery`.', 'exportUrl builds the address from the filters that were applied, not the ones being picked.'],
    ['The route of the export.', 'The route of the export.'],
    ['See [the handler](api/export.go:16) first. Then the rest.', 'See the handler first.'],
    ['# Heading\n\nBody.', 'Heading'],
    ['- one item\n- two', 'one item two'],
    ['```go\nfunc x() {}\n```\nAfter the code.', 'After the code.'],
    ['Calls v1.2 of the API today. More.', 'Calls v1.2 of the API today.'],
    ['', ''],
    [null, ''],
  ];
  for (const [note, want] of cases) assert.strictEqual(w.shortNote(note), want, JSON.stringify(note));
  const long = w.shortNote('word '.repeat(60), 40);
  assert.ok(long.length <= 40 && long.endsWith('…') && !long.includes('\n'), long);
  const whole = w.shortNote('word '.repeat(60), Infinity);
  assert.ok(whole.length === 299 && !whole.endsWith('…'), whole);
});

test('a step names its repo and the line its note goes under', () => {
  assert.deepStrictEqual([{ rel: 'web/src/api.ts' }, { rel: './api/main.go' }, { rel: 'main.go' }, { rel: '/abs/x.go' }, {}, null].map(w.stepRepo), ['web', 'api', '', '', '', '']);
  assert.deepStrictEqual([[[22, 22]], [[6, 9], [12, 14]], [[30, 50]], [[0, 4]], [], null].map(w.noteLine), [22, 6, 30, 0, 0, 0]);
  // the note over a long range: in view already, above the viewport, and with the code's first line below it
  assert.deepStrictEqual([{ noteTop: 500, codeBottom: 700, scrollTop: 400, height: 600 }, { noteTop: 500, codeBottom: 700, scrollTop: 640, height: 600 }, { noteTop: 500, codeBottom: 700, scrollTop: 0, height: 600 }, { noteTop: 3, codeBottom: 200, scrollTop: 90, height: 600 }].map(w.noteScroll), [null, 492, 492, 0]);
});

test('C asks and O shows in the editor, outside a field and without a modifier', () => {
  assert.deepStrictEqual(['c', 'C', 'o', 'O', 'x'].map(key => w.paneKey({ key })), ['ask', 'ask', 'show', 'show', '']);
  assert.strictEqual(w.paneKey({ key: 'c' }, { field: true }), '');
  assert.strictEqual(w.paneKey({ key: 'c', metaKey: true }), '');
  assert.strictEqual(w.paneKey({ key: 'o', altKey: true }), '');
});

test('the other walkthroughs leave out the one shown, the project\'s own first', () => {
  const tours = [{ encoded: 'a', project: 'p2' }, { encoded: 'b', project: 'p1' }, { encoded: 'c', project: 'p1' }, null, { project: 'p1' }];
  assert.deepStrictEqual(w.otherTours(tours, 'b', 'p1').map(t => t.encoded), ['c', 'a']);
  assert.deepStrictEqual(w.otherTours(tours, '', 'p1').map(t => t.encoded), ['b', 'c', 'a']);
  assert.deepStrictEqual(w.otherTours(null, '', 'p1'), []);
  assert.deepStrictEqual(w.otherTours([{ id: 2, encoded: 'a', project: 'p1' }, { id: 1, encoded: 'a', project: 'p1' }, { id: 3, encoded: 'b', project: 'p1' }], '', 'p1').map(t => t.id), [2, 3], 'the same walkthrough saved twice is listed once, its newest save');
});

test('summaryLine: the collapsed line of the Walkthrough pane', () => {
  assert.deepStrictEqual([{ steps: [1, 2, 3, 4], step: 1 }, { steps: [1], step: 0 }, { steps: [1, 2], step: 9 }, { steps: [] }, null].map(w.summaryLine), ['Step 2 of 4', 'Step 1 of 1', 'Step 2 of 2', '', '']);
});
