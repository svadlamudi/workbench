// Tests for web/wsjumputil.js, the pure part of ⌘J (wsjump.js).
const test = require('node:test');
const assert = require('node:assert');
const J = require('../web/wsjumputil.js');
const S = require('../web/steputil.js');

const item = (key, over = {}) => ({ path: '/ws/' + key, key, name: key, title: '', kind: 'ticket', group: null, hidden: false, archived: false, askCount: 0, next: { actor: 'none', text: '' }, ...over });
const GROUP = { id: 'w1', name: 'My tickets' };
const ITEMS = [
  item('PROJ-12', { title: 'Retry the export uploads', group: GROUP, askCount: 1, next: { actor: 'you', text: 'You: decide R-04' } }),
  item('PROJ-14', { title: 'Rotate the signing keys', group: GROUP, next: { actor: 'agent', text: 'Agent: tests' } }),
  item('review-31', { kind: 'review', title: 'Export retries in api' }),
  item('nt-tidy-docs', { kind: 'nt', title: 'Tidy the docs', hidden: true }),
  item('PROJ-9', { title: 'Old export', archived: true }),
];

test('matches every word anywhere in key, title, group and status', () => {
  assert.strictEqual(J.matches(ITEMS[0], 'export retry'), true);
  assert.strictEqual(J.matches(ITEMS[0], 'proj-12 tickets'), true);
  assert.strictEqual(J.matches(ITEMS[0], 'export keys'), false);
  assert.strictEqual(J.matches(ITEMS[0], '  '), true);
});

test('results group by the user groups first, kinds after, hidden last, counts over the whole inventory', () => {
  const r = J.results(ITEMS, '');
  assert.deepStrictEqual(r.sections.map(s => [s.name, s.items.map(i => i.key)]), [
    ['My tickets', ['PROJ-12', 'PROJ-14']], ['Reviews', ['review-31']], [J.HIDDEN, ['nt-tidy-docs']],
  ]);
  assert.deepStrictEqual([r.n, r.total], [4, 4]);
  assert.strictEqual(J.countLine(r.n, r.total), '4 workspaces');
  assert.strictEqual(J.countLine(2, r.total, 'export'), '2 of 4 workspaces match');
  assert.deepStrictEqual(r.flat, ['/ws/PROJ-12', '/ws/PROJ-14', '/ws/review-31', '/ws/nt-tidy-docs']);
});

test('results put the parked by you under Parked and those resting on their own under Quiet, after the rest', () => {
  const ago = d => new Date(Date.now() - d * 86400000).toISOString();
  const r = J.results([...ITEMS, item('PROJ-20', { parked: true, card: { lane: 'parked' } }), item('PROJ-21', { parked: true, since: ago(9), card: { lane: 'staging' } }),
    item('PROJ-22', { parked: true, since: ago(9), card: { lane: 'in-review' }, step: { word: 'Blocked', tone: 'wait', actor: 'others' } })], '');
  assert.deepStrictEqual(r.sections.filter(s => s.id === 'parked' || s.id === 'quiet').map(s => [s.name, s.items.map(i => i.key)]), [[J.PARKED, ['PROJ-20']], [J.QUIET, ['PROJ-21']]]);
  assert.ok(r.sections.some(s => s.id !== 'parked' && s.id !== 'quiet' && s.items.some(i => i.key === 'PROJ-22')), 'as old but blocked on others: in its own section, as its chip counts it');
  assert.strictEqual(J.COLUMNS.find(c => c[0] === 'park')[1], S.REST_WORDS, 'the grid\'s column for the bucket holding both is named as steputil names it');
  // T13: one word for one thing: the grid's columns are steputil's BUCKETS, by their words
  assert.deepStrictEqual(J.COLUMNS.map(c => [c[1], c[2]]), S.BUCKETS.map(b => [b[1], b[2]]));
  assert.deepStrictEqual([J.PARKED, J.QUIET], [S.bucketWord('parked'), S.bucketWord('quiet')]);
  const grid = J.columns([item('PROJ-22', { parked: true, since: ago(9), card: { lane: 'in-review' }, step: { word: 'Blocked', tone: 'wait', actor: 'others' } })], '');
  assert.deepStrictEqual(grid.cols.filter(c => c.items.length).map(c => [c.name, c.items.map(i => i.key)]), [['Blocked', ['PROJ-22']]], 'idle 9 days but blocked on others: Blocked, not Parked');
});

test('the switcher, the preview and ⌘J hold no bucket word of their own: they read steputil\'s table (L-1, L-2)', () => {
  const fs = require('node:fs'), path = require('node:path');
  for (const f of ['wsjumputil.js', 'wspreview.js', 'wsswitch.js']) {
    const src = fs.readFileSync(path.join(__dirname, '..', 'web', f), 'utf8');
    assert.deepStrictEqual(['Waiting on others', 'Agents working', 'Parked & quiet', "'Needs you'", "'Blocked'", "'Parked'", "'Quiet'"].filter(w => src.includes(w)), [], f);
  }
});

test('results narrow and rank by where the words hit, and count hidden matches', () => {
  const r = J.results(ITEMS, 'export');
  assert.deepStrictEqual(r.flat, ['/ws/PROJ-12', '/ws/review-31']);
  assert.deepStrictEqual([r.n, r.total], [2, 4]);
  const hidden = J.results(ITEMS, 'tidy');
  assert.deepStrictEqual(hidden.sections.map(s => s.name), [J.HIDDEN]);
  assert.strictEqual(hidden.n, 1);
  const keyFirst = J.results([item('a', { title: 'about proj' }), item('proj-2')], 'proj');
  assert.deepStrictEqual(keyFirst.flat, ['/ws/proj-2', '/ws/a']);
});

test('highlight marks every match and escapes the rest', () => {
  assert.strictEqual(J.highlight('Export setup <export>', 'export'), '<mark>Export</mark> setup &lt;<mark>export</mark>&gt;');
  assert.strictEqual(J.highlight('abc', ''), 'abc');
});

test('whoActs: an ask means you, else the next actor', () => {
  assert.deepStrictEqual(J.whoActs(ITEMS[0]), { actor: 'you', label: 'You' });
  assert.deepStrictEqual(J.whoActs(ITEMS[1]), { actor: 'agent', label: 'Agent' });
  assert.deepStrictEqual(J.whoActs(item('x', { next: { actor: 'others' } })), { actor: 'others', label: 'Waiting' });
  assert.deepStrictEqual(J.whoActs(item('x', { next: { actor: 'bogus' } })), { actor: 'none', label: '' });
});

test('step wraps and starts at an end with nothing selected', () => {
  assert.deepStrictEqual([J.step(-1, 1, 3), J.step(-1, -1, 3), J.step(2, 1, 3), J.step(0, -1, 3), J.step(0, 1, 0)], [0, 2, 0, 2, -1]);
});

test('actTarget is the target workspace primary, none when disabled or missing', () => {
  const ran = [];
  const primaries = {
    '/ws/PROJ-12': { id: 'decide', label: 'Decide R-04', consequence: 'Sends R-04', run: () => ran.push('decide') },
    '/ws/PROJ-14': { id: 'ship', label: 'Ship', disabled: 'CI red', run: () => ran.push('ship') },
  };
  const primaryOf = p => primaries[p] || null;
  const t = J.actTarget(ITEMS[0], primaryOf);
  assert.deepStrictEqual([t.path, t.id, t.label, t.consequence], ['/ws/PROJ-12', 'decide', 'Decide R-04', 'Sends R-04']);
  t.run();
  assert.deepStrictEqual(ran, ['decide']);
  assert.strictEqual(J.actTarget(ITEMS[1], primaryOf), null);
  assert.strictEqual(J.actTarget(ITEMS[2], primaryOf), null);
});

test('alsoFound and fileCount over the find answer', () => {
  assert.strictEqual(J.fileCount({ matches: [{ path: 'a.go' }, { path: 'a.go' }, { path: 'b.go' }] }), 2);
  assert.strictEqual(J.fileCount(null), 0);
  assert.strictEqual(J.alsoFound(12, ' retry ', 'PROJ-12'), '12 files mention “retry” in PROJ-12 · ⌘⇧F to search code');
  assert.strictEqual(J.alsoFound(1, 'x', 'PROJ-12'), '1 file mentions “x” in PROJ-12 · ⌘⇧F to search code');
  assert.strictEqual(J.alsoFound(0, 'x', 'PROJ-12'), '');
});

test('nextLine reads blocked on you as Blocked (yours), else the next step', () => {
  assert.deepStrictEqual(J.nextLine(item('x', { state: 'waitYou', status: 'tag api v1.8' })), { actor: 'you', text: 'Blocked: tag api v1.8 (yours)' });
  assert.deepStrictEqual(J.nextLine(ITEMS[1]), { actor: 'agent', text: 'Agent: tests' });
  assert.strictEqual(J.nextLine(item('x')), null);
});

// ---- the step every nav surface shows, and the hover card

const T0 = Date.parse('2026-01-10T12:00:00Z'), minsAgo = m => new Date(T0 - m * 60e3).toISOString();
const openAsk = (kind, title, m) => ({ kind, title, since: minsAgo(m), state: 'open' });

test('stepOf reads the inventory\'s step and only guesses without one', () => {
  const given = J.stepOf({ state: 'work', step: { word: 'Decide', actor: 'you', count: 2, tone: 'you', next: 'You: decide R-04', primary: 'answer' } });
  assert.deepStrictEqual(given, { word: 'Decide', actor: 'you', count: 2, tone: 'you', next: 'You: decide R-04', primary: 'answer' });
  const guesses = { fail: 'Stopped', work: 'Working', wait: 'Blocked', done: 'Done', idle: 'Idle' };
  assert.deepStrictEqual(Object.keys(guesses).map(state => J.stepOf({ state }).word), Object.values(guesses));
  assert.deepStrictEqual([J.stepOf({ state: 'you', asks: [openAsk('question', 'Which?', 5)] }).word, J.stepOf({ state: 'idle', kind: 'review' }).word], ['Answer', 'Watching']);
});

test('stepHTML is an orange pill with the count where you act, a toned word otherwise, nothing when idle', () => {
  assert.strictEqual(J.stepHTML({ word: 'Decide', tone: 'you', count: 2 }), '<span class="step-pill">Decide <b>2</b></span>');
  assert.strictEqual(J.stepHTML({ word: 'Blocked', tone: 'wait', count: 0 }), '<span class="step-word" data-tone="wait">Blocked</span>');
  assert.strictEqual(J.stepHTML({ word: 'Idle', tone: 'idle' }), '');
});

test('byStep is the one bucket order: what needs you, the stopped, the working, the waiting, the idle, the parked', () => {
  const states = ['done', 'idle', 'wait', 'work', 'fail', 'you'].map(state => ({ state, asks: state === 'you' ? [openAsk('turn', 'Reply', 1)] : [] }));
  assert.deepStrictEqual(J.byStep(states).map(i => i.state), ['you', 'fail', 'work', 'wait', 'idle', 'done']);
  assert.deepStrictEqual(J.byStep(states).map(S.bucketOf), S.BUCKETS.map(b => b[0]));
});

test('recentActivity is the last three things, newest first, from asks, the session and the ledger', () => {
  const it = { asks: [openAsk('decision', 'Backoff ceiling', 60)], ticket: { started: '2026-01-08', review: { submitted: minsAgo(30), round: 2 } } };
  const messages = [{ role: 'assistant', at: minsAgo(5), text: 'Wrote the retry test' }, { role: 'user', at: minsAgo(10), text: 'go on' }];
  assert.deepStrictEqual(J.recentActivity(it, messages, { now: T0 }), [
    { ago: '5m', text: 'Wrote the retry test' }, { ago: '10m', text: 'You: go on' }, { ago: '30m', text: 'Round 1 sent to the agent' },
  ]);
  assert.deepStrictEqual(J.recentActivity({ since: minsAgo(120) }, [], { now: T0 }), [{ ago: '2h', text: 'Last active' }]);
  const queued = { ticket: { review: { submitted: minsAgo(30), round: 5, queued: [4] } } };
  assert.deepStrictEqual(J.recentActivity(queued, [], { now: T0 }).map(e => e.text), ['Round 4 queued for the agent'], 'a round on the queue has not been sent');
});

test('previewOf always carries the PR and CI chips, dashed when there is none', () => {
  const it = { key: 'PROJ-1104', title: 'Retry budget', state: 'you', asks: [openAsk('decision', 'Backoff ceiling', 60)], ticket: { repos: [{ name: 'api', branch: 'me/PROJ-1104' }] } };
  const none = J.previewOf(it, { now: T0 });
  assert.deepStrictEqual([none.meta.branch, none.meta.pr, none.meta.ci], ['me/PROJ-1104', { text: 'No PR yet', none: true }, { text: 'CI —', tone: 'none' }]);
  assert.deepStrictEqual([none.live.label, none.live.text, none.asks, none.when], ['Decide:', 'Backoff ceiling', 1, 'asked 1h ago']);
  const withPR = J.previewOf(it, { now: T0, pr: { count: 1, prs: [{ number: 412 }], state: 'draft', ci: 'green' } });
  assert.deepStrictEqual([withPR.meta.pr, withPR.meta.ci], [{ text: '#412 draft', none: false }, { text: 'CI passing', tone: 'ok' }]);
});

test('a card says the step, and a review card its PRs and stage, never a builder\'s facts', () => {
  const step = { word: 'Review', actor: 'you', count: 1, tone: 'you', next: 'Send round 2 to the agent', primary: 'send-round' };
  const builder = J.previewOf({ key: 'PROJ-12', state: 'you', step, asks: [openAsk('handoff', 'Review hand-off', 5)], ticket: { repos: [] } }, { now: T0 });
  assert.deepStrictEqual([builder.live.label, builder.live.text, builder.live.answer], ['Review:', 'Send round 2 to the agent', false]);
  const pr = { url: 'https://example.test/acme/api/pull/309', repo: 'acme/api', number: 309, ci: 'fail', myReview: 'COMMENTED' };
  const theirs = { repos: [{ name: 'api', branch: 'me/PROJ-14' }], started: '2026-01-06', lastActivity: minsAgo(18) };
  const space = { key: 'PROJ-14', kind: 'review', state: 'idle', asks: [], ticket: theirs, mark: { created: minsAgo(1), prs: [pr] }, review: { cur: 'publish', prs: [pr] } };
  const p = J.previewOf(space, { now: T0, pr: { count: 0, prs: [] } });
  assert.deepStrictEqual(p.meta, { review: true, branch: 'api#309', pr: { text: 'Published', none: false }, ci: { text: 'CI failing', tone: 'bad' } });
  assert.deepStrictEqual(p.activity, [{ ago: '1m', text: 'Review space made' }], "not the author's ticket");
  const request = J.previewOf({ key: 'PROJ-13', kind: 'review-request', state: 'you', asks: [], since: minsAgo(60), card: { prs: [{ ...pr, ci: 'pass' }] } }, { now: T0 });
  assert.deepStrictEqual([request.meta.branch, request.meta.pr.text, request.meta.ci.text, request.live.answer], ['api#309', 'Not started', 'CI passing', false]);
  assert.deepStrictEqual(request.activity, [{ ago: '1h', text: 'Review asked' }]);
});

test('activityWords: Recent says what happened in plain words, never a tool name or a raw slash command', () => {
  const cases = [
    [{ role: 'user', text: '/ticket:ticket PROJ-12' }, 'You started the ticket'],
    [{ role: 'user', text: '/acme:review-local PROJ-12' }, 'You ran review local'],
    [{ role: 'user', text: 'go on' }, 'You: go on'],
    [{ role: 'assistant', text: '', tools: [{ name: 'AskUserQuestion', detail: 'Which cursor?' }] }, 'Asked: Which cursor?'],
    [{ role: 'assistant', text: 'AskUserQuestion PROJ-12 round 3 is only two comments' }, 'Asked PROJ-12 round 3 is only two comments'],
    [{ role: 'assistant', text: '', tools: [{ name: 'Read', detail: 'a.go' }, { name: 'Bash', detail: 'make test' }] }, 'Ran make test · 1 more'],
    [{ role: 'assistant', text: '', tools: [{ name: 'Edit', detail: 'api/retry.go' }] }, 'Edited api/retry.go'],
    [{ role: 'assistant', text: '', tools: [{ name: 'TodoWrite', detail: '{"todos":[]}' }] }, 'Updated its to-do list'],
    [{ role: 'assistant', text: '', tools: [{ name: 'mcp__jira__search', detail: 'x' }] }, 'Used a connected tool'],
    [{ role: 'assistant', text: '', tools: [{ name: 'SomethingNew', detail: 'x' }] }, 'Used a tool'],
    [{ role: 'assistant', text: 'Wrote the retry test', tools: [{ name: 'Bash' }] }, 'Wrote the retry test'],
    [{ role: 'note', text: 'Session resumed' }, 'Session resumed'],
    [{ role: 'assistant', text: '' }, ''], [null, ''],
    // r23: a line of Recent is plain text, the session's Markdown marks off
    [{ role: 'assistant', text: 'R-03 is **NOT YET** covered' }, 'R-03 is NOT YET covered'],
    [{ role: 'assistant', text: '## Plan\nmore' }, 'Plan'],
    [{ role: 'assistant', text: '- ran `go test ./...` and __all__ passed' }, 'ran go test ./... and all passed'],
    [{ role: 'note', text: '**Session resumed**' }, 'Session resumed'],
    [{ role: 'assistant', text: 'rows * 2 stay as they are' }, 'rows * 2 stay as they are'],
  ];
  for (const [m, want] of cases) assert.strictEqual(J.activityWords(m), want, JSON.stringify(m));
  const T = Date.parse('2026-01-10T12:00:00Z'), ago = min => new Date(T - min * 60000).toISOString();
  const messages = [{ role: 'assistant', at: ago(2), text: '', tools: [{ name: 'AskUserQuestion', detail: 'Which cursor?' }] }, { role: 'user', at: ago(9), text: '/ticket:ticket PROJ-12' }];
  const asking = { asks: [{ id: 'a', kind: 'question', title: 'Which cursor?', state: 'open', since: ago(2) }] };
  assert.deepStrictEqual(J.recentActivity(asking, messages, { now: T, asked: false }).map(e => e.text), ['You started the ticket'], 'a card that lists the open ask does not say it again');
  assert.deepStrictEqual(J.recentActivity({}, messages, { now: T, asked: false }).map(e => e.text), ['Asked: Which cursor?', 'You started the ticket'], 'an answered question is history');
});

// ---- ⌘J's grid (option C) and the preview's entries (option B)

const stepped = (key, tone, over = {}) => item(key, { step: { word: tone, actor: tone === 'you' ? 'you' : 'none', tone, count: 0, next: '', primary: '' }, ...over });
const FLEET = [
  stepped('PROJ-1', 'idle', { title: 'Export the audit log', since: '2026-01-01T10:00:00Z' }),
  stepped('PROJ-2', 'you', { title: 'Retry the export uploads', since: '2026-01-01T09:00:00Z' }),
  stepped('PROJ-3', 'work', { title: 'Rotate the signing keys', since: '2026-01-01T11:00:00Z' }),
  stepped('PROJ-4', 'fail', { title: 'Paginate the invoice list', since: '2026-01-01T12:00:00Z' }),
  stepped('PROJ-5', 'done', { title: 'Trim the export cache', since: '2026-01-01T08:00:00Z' }),
  stepped('PROJ-6', 'you', { title: 'Parked with an ask', parked: true }),
  stepped('PROJ-7', 'wait', { title: 'Waits on a review', since: '2026-01-01T13:00:00Z' }),
  stepped('PROJ-8', 'idle', { title: 'Hidden one', hidden: true }),
  stepped('PROJ-9', 'idle', { title: 'Gone', archived: true }),
];
const keysOf = c => c.items.map(i => i.key);

test('columnOf is the column of the one bucketing: stopped and waiting have their own, an ask leads even when parked', () => {
  assert.deepStrictEqual(FLEET.slice(0, 8).map(J.columnOf), ['idle', 'you', 'work', 'stopped', 'park', 'you', 'wait', 'park']);
  assert.deepStrictEqual(FLEET.slice(0, 8).map(J.columnOf), FLEET.slice(0, 8).map(it => ({ you: 'you', stopped: 'stopped', working: 'work', waiting: 'wait', idle: 'idle', parked: 'park' })[S.bucketOf(it)]));
});

test('columns are named by state, the latest active first inside each, the loose asks closing Needs you', () => {
  const loose = [{ id: 'a1', key: 'PROJ-30', title: 'Pick the export format', state: 'open' }, { id: 'a2', title: 'Answered', state: 'done' }, { id: 'a3', title: 'In a workspace', workspace: '/ws/PROJ-2' }];
  const r = J.columns(FLEET, '', { loose });
  assert.deepStrictEqual(r.cols.map(c => [c.id, c.name, keysOf(c)]), [
    ['you', 'Needs you', ['PROJ-2', 'PROJ-6']], ['stopped', 'Stopped', ['PROJ-4']], ['work', 'Working', ['PROJ-3']], ['wait', 'Blocked', ['PROJ-7']], ['idle', 'Idle', ['PROJ-1']], ['park', 'Parked & quiet', ['PROJ-5', 'PROJ-8']],
  ]);
  assert.deepStrictEqual(r.cols[0].refs, ['/ws/PROJ-2', '/ws/PROJ-6', 'ask:a1']);
  assert.deepStrictEqual([r.n, r.total, r.asks, r.flat.length], [8, 8, 1, 9]);
});

test('the Stopped and Waiting columns are there only while a workspace is stopped or waits', () => {
  const calm = FLEET.filter(it => it.key !== 'PROJ-4' && it.key !== 'PROJ-7');
  assert.deepStrictEqual(J.columns(calm, '').cols.map(c => c.name), ['Needs you', 'Working', 'Idle', 'Parked & quiet']);
  assert.deepStrictEqual(J.columns(FLEET, 'export').cols.map(c => c.name), ['Needs you', 'Stopped', 'Working', 'Blocked', 'Idle', 'Parked & quiet'], 'typing does not reshape the grid');
});

test('columns narrow by the words typed, empty columns staying, the best match first', () => {
  const r = J.columns(FLEET, 'export');
  assert.deepStrictEqual(r.cols.map(c => keysOf(c)), [['PROJ-2'], [], [], [], ['PROJ-1'], ['PROJ-5']]);
  assert.deepStrictEqual([r.n, r.total], [3, 8]);
  assert.deepStrictEqual(J.columns(FLEET, 'proj-3 keys').flat, ['/ws/PROJ-3']);
  assert.deepStrictEqual(J.columns(FLEET, 'zzz').flat, []);
});

test('gridMove: up and down wrap inside a column, left and right skip empty columns and keep the row', () => {
  const cols = [{ refs: ['a', 'b', 'c'] }, { refs: [] }, { refs: ['d'] }, { refs: ['e', 'f'] }];
  assert.strictEqual(J.gridMove(cols, 'a', 'down'), 'b');
  assert.strictEqual(J.gridMove(cols, 'c', 'down'), 'a');
  assert.strictEqual(J.gridMove(cols, 'a', 'up'), 'c');
  assert.strictEqual(J.gridMove(cols, 'b', 'right'), 'd');
  assert.strictEqual(J.gridMove(cols, 'd', 'right'), 'e');
  assert.strictEqual(J.gridMove(cols, 'f', 'right'), 'b');
  assert.strictEqual(J.gridMove(cols, 'c', 'left'), 'f');
  assert.strictEqual(J.gridMove(cols, 'f', 'left'), 'd');
  assert.strictEqual(J.gridMove(cols, 'gone', 'down'), 'a');
  assert.strictEqual(J.gridMove([{ refs: [] }], 'a', 'down'), '');
});

test('the list moves with step over the flat rows, in both directions', () => {
  const flat = J.results(ITEMS, '').flat;
  assert.deepStrictEqual([J.step(0, 1, flat.length), J.step(flat.length - 1, 1, flat.length), J.step(0, -1, flat.length)], [1, 0, flat.length - 1]);
});

test('previewEntries lists the changed files, capped, then the PRs, each ready to land on', () => {
  const files = [{ path: '/ws/a/api/export.go', rel: 'api/export.go', status: 'modified' }, { path: '/ws/a/new.go', rel: 'new.go', status: 'added' }, { path: '/ws/a/x.go', rel: 'x.go' }];
  const prs = [{ repo: 'acme/api', url: 'https://github.test/acme/api/pull/251', number: 251, state: 'OPEN', ci: 'red' }, { repo: 'web', url: 'https://github.test/acme/web/pull/7' }, { repo: 'none' }];
  const m = J.previewEntries({ files, deleted: ['/ws/a/old.go'], prs, max: 3 });
  assert.deepStrictEqual(m.entries, [
    { kind: 'file', path: '/ws/a/api/export.go', name: 'export.go', dir: 'api', letter: 'M' },
    { kind: 'file', path: '/ws/a/new.go', name: 'new.go', dir: '', letter: 'A' },
    { kind: 'file', path: '/ws/a/x.go', name: 'x.go', dir: '', letter: 'M' },
    { kind: 'pr', url: 'https://github.test/acme/api/pull/251', ref: 'api#251', state: 'open', ci: 'red' },
    { kind: 'pr', url: 'https://github.test/acme/web/pull/7', ref: 'web#7', state: '', ci: '' },
  ]);
  assert.deepStrictEqual([m.files, m.more, m.prs], [4, 1, 2]);
  assert.deepStrictEqual(J.previewEntries().entries, []);
});

test('drillStep moves inside the preview and stops at its ends', () => {
  assert.deepStrictEqual([J.drillStep(0, 1, 3), J.drillStep(2, 1, 3), J.drillStep(0, -1, 3), J.drillStep(0, 1, 0)], [1, 2, 0, -1]);
});

test('askBlock: several decisions show once each; a title the chip said stays when only a list is left (N-S5)', () => {
  const q1 = 'Pass 5 found a real bug in the retry. How should I proceed?', q2 = 'Keep the old flag?';
  assert.deepStrictEqual(J.askBlock({ kind: 'decision', title: `2 decisions: ${q1}`, questions: [{ text: q1 }, { text: q2 }] }, []),
    { label: '2 decisions', title: '', detail: '', opts: [q1, q2] });
  assert.deepStrictEqual(J.askBlock({ kind: 'reply', title: 'Answer the comment on these PRs', detail: 'api#12, web#7' }, ['Answer the comment on these PRs']),
    { label: 'The ask', title: 'Answer the comment on these PRs', detail: 'api#12, web#7', opts: [] });
  assert.deepStrictEqual(J.askBlock({ title: 'Answer the gate', detail: 'the plan · the cursor' }, ['Answer the gate'], ['Answer the gate']), { label: 'The ask', title: '', detail: 'the plan · the cursor', opts: [] }, 'a session row says it on the line above');
  assert.deepStrictEqual(J.askBlock({ title: 'Ship it?', options: ['Yes', { label: 'No' }] }, ['ship it?']), { label: 'The ask', title: '', detail: '', opts: ['Yes', 'No'] });
  assert.deepStrictEqual(J.askBlock({ title: 'Which store?', questions: [{ text: 'Which store?', options: ['A', 'B'] }] }, []), { label: 'The ask', title: 'Which store?', detail: '', opts: ['A', 'B'] });
  assert.strictEqual(J.askBlock({ title: 'Ship it?' }, ['Ship it?']), null);
});

test('what ⌘J says with nothing listed: no workspaces yet whatever is typed, or no match for the words', () => {
  for (const [total, loose, q, want] of [
    [0, 0, '', { kind: 'none', title: 'No workspaces yet', hint: '' }],
    [0, 0, 'abc', { kind: 'none', title: 'No workspaces yet', hint: '' }],
    [5, 0, 'zzz', { kind: 'nomatch', title: 'No workspace matches', hint: 'Nothing matches. Esc clears the words.' }],
    [5, 0, '', { kind: '', title: '', hint: '' }],
    [0, 1, '', { kind: '', title: '', hint: '' }],
  ]) assert.deepStrictEqual(J.emptyState(total, loose, q), want, JSON.stringify([total, loose, q]));
});

test('stepOf counts the questions of the decisions a step waits on, for every nav view, as the header, ⌘J and Home do (N-S8, r13fable-2)', () => {
  const decide = { word: 'Decide', tone: 'you', actor: 'you', count: 1 };
  const cases = [
    ['one ask, two decisions: Decide 2', decide, [{ kind: 'decision', questions: [{ id: '1' }, { id: '2' }] }, { kind: 'turn' }], 2],
    ['a gate is one', { ...decide, count: 2 }, [{ kind: 'gate' }, { kind: 'decision', questions: [{}, {}, {}] }], 4],
    ['an answered one counts no more', decide, [{ kind: 'decision', state: 'answered', questions: [{}, {}] }, { kind: 'decision' }], 1],
    ['a Decide with no decision in it (a merge) keeps its count', { ...decide, count: 3 }, [{ kind: 'merge' }], 3],
    ['any other step as it is', { word: 'Reply', tone: 'you', actor: 'you', count: 1 }, [{ kind: 'decision', questions: [{}, {}] }], 1],
  ];
  for (const [name, step, asks, want] of cases) assert.strictEqual(J.stepOf(item('PROJ-30', { step, asks })).count, want, name);
});

test('stateWord words an ended turn Your turn, as the header chip does, with the asks open; stepOf is it (N-15)', () => {
  const decide = { word: 'Decide', tone: 'you', actor: 'you', count: 1 }, reply = { word: 'Reply', tone: 'you', actor: 'you', count: 1 };
  const cases = [
    ['a decision step that leads with an ended turn', decide, [{ kind: 'turn' }, { kind: 'decision', questions: [{}] }], ['Your turn', 2]],
    ['a reply to a waiting prompt', reply, [{ kind: 'waiting' }], ['Your turn', 1]],
    ['the step\'s own ask is not the one it leads with', reply, [{ kind: 'primary', source: 'step' }, { kind: 'turn' }], ['Your turn', 1]],
    ['an answered turn is no turn', decide, [{ kind: 'turn', state: 'answered' }, { kind: 'decision', questions: [{}, {}] }], ['Decide', 2]],
    ['a decision first keeps Decide', decide, [{ kind: 'decision', questions: [{}, {}] }, { kind: 'turn' }], ['Decide', 2]],
    ['a question keeps its word', { word: 'Answer', tone: 'you', actor: 'you', count: 1 }, [{ kind: 'question' }], ['Answer', 1]],
    ['not yours: as it is', { word: 'Working', tone: 'work', actor: 'agent', count: 0 }, [{ kind: 'turn' }], ['Working', 0]],
  ];
  for (const [name, step, asks, want] of cases) { const st = J.stateWord(item('PROJ-31', { step, asks })); assert.deepStrictEqual([st.word, st.count], want, name); }
  assert.strictEqual(J.stepOf, J.stateWord);
  assert.deepStrictEqual([J.stepOf({ state: 'you', asks: [openAsk('turn', 'Done?', 1)] }).word, J.TURN_WORD], ['Your turn', 'Your turn']);
});

test('restStep words a parked or quiet step with how long it has rested; any other as it is (W57-2)', () => {
  const since = new Date(Date.now() - 9 * 86400000 - 60000).toISOString();
  const cases = [
    [{ word: 'Quiet', tone: 'idle' }, since, 'Quiet · 9d'],
    [{ word: 'Parked', tone: 'idle' }, since, 'Parked · 9d'],
    [{ word: 'Quiet', tone: 'idle' }, '', 'Quiet'],
    [{ word: 'Idle', tone: 'idle' }, since, 'Idle'],
  ];
  for (const [st, at, want] of cases) assert.strictEqual(J.restStep(st, { since: at }).word, want);
});
