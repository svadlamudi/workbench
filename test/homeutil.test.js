// Tests for web/homeutil.js: the one state classifier, the Needs you rows (dedupe, verbs, sentences,
// ranking, grouping, destinations), the wait scale, PR pips, the stage lanes, the merge ladder and
// the shipped trend.
const test = require('node:test');
const assert = require('node:assert');
const u = require('../web/homeutil.js');

const NOW = Date.parse('2026-12-10T12:00:00Z');
const HOUR = 3600000, DAY = 24 * HOUR;
const iso = ago => new Date(NOW - ago).toISOString();
const step = (word, actor, tone, next = '') => ({ word, actor, tone, count: 0, next, primary: '' });
const stage = cur => ({ cur, steps: u.LANES.map(([id, label]) => ({ id, label, cur: id === cur })) });
const item = (key, over = {}) => ({ path: '/s/' + key, key, name: key, state: 'idle', asks: [], askCount: 0, since: iso(60000), status: '', kind: 'ticket', ...over });
const ask = (id, key, over = {}) => ({ id, workspace: key ? '/s/' + key : '', key, kind: 'question', title: 'Pick ' + id + '?', since: iso(HOUR), state: 'open', ...over });
const withAsks = (it, ...asks) => ({ ...it, asks, askCount: asks.length });

test('stateOf: the one bucketing in Home\'s words; a stopped agent is Stopped with an ask or without, Watching waits on others however long', () => {
  const cases = [
    ['stopped', item('A', { step: step('Stopped', 'none', 'fail') })],
    ['stopped', withAsks(item('B', { step: step('Stopped', 'none', 'fail') }), ask('b', 'B'))],
    ['stopped', item('C', { state: 'fail' })],
    ['you', withAsks(item('D'), ask('d', 'D'))],
    ['you', item('E', { step: step('Review', 'you', 'you') })],
    ['you', item('F', { state: 'waitYou' })],
    ['agent', item('G', { step: step('Working', 'agent', 'work') })],
    ['agent', item('H', { step: step('Idle', 'none', 'idle'), agentWorking: true })],
    ['others', item('I', { step: step('Watching', 'others', 'idle') })],
    ['others', item('J', { step: step('Watching', 'others', 'idle'), since: iso(9 * DAY), parked: true, card: { lane: 'in-review' } })],
    ['parked', item('J2', { step: step('Stopped', 'none', 'fail'), card: { lane: 'parked' } })],
    ['others', item('K', { step: step('Blocked', 'others', 'wait') })],
    ['others', item('L', { state: 'wait' })],
    ['done', item('M', { step: step('Done', 'none', 'done') })],
    ['parked', item('N', { parked: true })],
    ['parked', item('O', { since: iso(8 * DAY), parked: true })],
    ['parked', item('P', { card: { lane: 'parked' }, step: step('Watching', 'others', 'idle') })],
    ['idle', item('Q')],
    ['idle', withAsks(item('R'), ask('r', 'R', { state: 'answered' }))],
  ];
  for (const [want, it] of cases) assert.strictEqual(u.stateOf(it, NOW), want, it.key);
  const S = require('../web/steputil.js'), same = { you: 'you', stopped: 'stopped', agent: 'working', others: 'waiting', idle: 'idle', done: 'parked', parked: 'parked' };
  for (const [, it] of cases) assert.strictEqual(same[u.stateOf(it, NOW)], S.bucketOf(it), it.key + ': Home and the one bucketing agree');
});

test('glance, counts and segments agree, and leave out hidden workspaces unless an ask waits', () => {
  const items = [
    item('A', { step: step('Stopped', 'none', 'fail') }), withAsks(item('B'), ask('b1', 'B'), ask('b2', 'B')), withAsks(item('C', { hidden: true }), ask('c', 'C')),
    item('D', { hidden: true }), item('E', { step: step('Working', 'agent', 'work') }), withAsks(item('F', { agentWorking: true }), ask('f', 'F')), item('G', { archived: true }),
  ];
  const asks = [ask('b1', 'B'), ask('b2', 'B'), ask('c', 'C'), ask('f', 'F'), ask('loose', ''), ask('old', 'B', { state: 'answered' })];
  const g = u.glance(items, { now: NOW });
  assert.deepStrictEqual(u.STATES.map(s => g[s].map(i => i.key)), [['A'], ['B', 'C', 'F'], ['E'], [], [], [], []]);
  assert.deepStrictEqual(u.counts(items, asks, { now: NOW }), { stopped: 1, you: 3, agent: 1, others: 0, idle: 0, done: 0, parked: 0, total: 5, working: 2, asks: 5, loose: 1, workspaces: 3 });
  const segs = u.segments(items, { now: NOW });
  assert.deepStrictEqual(segs.map(s => [s.id, s.label, s.tone, s.n]), [['stopped', 'Stopped', 'fail', 1], ['you', 'You', 'you', 3], ['agent', 'Working', 'work', 1],
    ['others', 'Blocked', 'wait', 0], ['idle', 'Idle', 'idle', 0], ['done', 'Done', 'done', 0], ['parked', 'Parked & quiet', 'idle', 0]]);
  assert.ok(segs[0].tip.endsWith('Click shows only these.') && !segs[4].tip.includes('Click'));
  const withLoose = u.segments(items, { now: NOW, loose: 2 }).find(x => x.id === 'you');
  assert.deepStrictEqual([withLoose.n, /2 of them outside the fleet/.test(withLoose.tip)], [5, true], 'You counts the places outside the fleet, as the badge does');
});

test('ageWords and waitBar: one capped scale for every row', () => {
  assert.deepStrictEqual([iso(20000), iso(59 * 60000), iso(5 * HOUR), iso(49 * HOUR), ''].map(s => u.ageWords(s, NOW)), ['now', '59m', '5h', '2d', '']);
  const cases = [
    [iso(20 * 60000), { frac: 0.07, over: false, tone: 'fresh', words: '20m' }],
    [iso(HOUR), { frac: 0.18, over: false, tone: 'fresh', words: '1h' }],
    [iso(4 * HOUR), { frac: 0.41, over: false, tone: 'aging', words: '4h' }],
    [iso(36 * HOUR), { frac: 0.93, over: false, tone: 'old', words: '36h' }],
    [iso(5 * DAY), { frac: 1, over: true, tone: 'old', words: '5d' }],
    ['', { frac: 0, over: false, tone: 'none', words: '' }],
  ];
  for (const [since, want] of cases) { const got = u.waitBar(since, NOW); assert.deepStrictEqual({ ...got, frac: Math.round(got.frac * 100) / 100 }, want, since); }
});

test('verbOf: a verb that names what you do; tierOf: agents blocked on you, then people, then wrap-ups', () => {
  const kinds = {
    question: ['Answer', 0], waiting: ['Answer', 0], turn: ['Answer', 0], decision: ['Answer', 0], gate: ['Answer', 0], signin: ['Answer', 0], blocked: ['Answer', 0],
    handoff: ['Review', 0], qa: ['Review', 0], drafts: ['Review', 0], 'round-error': ['Fix', 0],
    answer: ['Answer', 1], review: ['Review', 1], rereview: ['Review', 1], conflict: ['Fix', 1], ci: ['Fix', 1],
    merge: ['Merge', 2], cleanup: ['Review', 2],
  };
  for (const [kind, want] of Object.entries(kinds)) assert.deepStrictEqual([u.verbOf({ kind }, null), u.tierOf({ kind })], want, kind);
  assert.ok(Object.values(kinds).every(([v]) => u.VERBS.includes(v)));
  assert.strictEqual(u.verbOf({ kind: 'primary', source: 'step' }, { step: step('Review', 'you', 'you') }), 'Review');
  assert.strictEqual(u.verbOf({ kind: 'primary', source: 'step' }, { step: step('Sign in', 'you', 'you') }), 'Answer');
  // H18: a session at a permission prompt goes to its terminal to allow or deny it, never "Answer"
  for (const [ask, session, want] of [
    [{ kind: 'waiting' }, { detail: 'permission prompt: Bash(git push origin me/KEY-9)' }, 'Allow or deny'],
    [{ kind: 'waiting', title: "Approve the session's permission request" }, null, 'Allow or deny'],
    [{ kind: 'turn' }, { waitingFor: 'Permission request' }, 'Allow or deny'],
    [{ kind: 'waiting' }, { detail: 'picker: choose a model' }, 'Answer'],
    [{ kind: 'question', title: 'Which permission model?' }, null, 'Answer'],
  ]) assert.strictEqual(u.verbOf(ask, null, session), want, JSON.stringify([ask, session]));
  assert.ok(u.VERBS.includes(u.ALLOW));
});

test('dedupe: a derived gate yields to the server ask of the same workspace', () => {
  const asks = [
    ask('s-gate', 'A', { kind: 'decision', source: 'asks' }), ask('derived:gate:A', 'A', { kind: 'gate', source: 'derived' }),
    ask('derived:gate:B', 'B', { kind: 'gate', source: 'derived' }), ask('derived:turn:1', 'A', { kind: 'turn', source: 'derived' }),
    ask('s-loose', '', { key: 'C', kind: 'question', source: 'asks' }), ask('derived:gate:C', '', { key: 'C', kind: 'gate', source: 'derived' }), ask('gone', 'A', { state: 'answered' }),
  ];
  assert.deepStrictEqual(u.dedupe(asks).map(a => a.id), ['s-gate', 'derived:gate:B', 'derived:turn:1', 's-loose']);
});

test('questionIn leads with what is asked', () => {
  const cases = [
    ['I fixed three. Should a missing tax line show as 0.00 or be left out?', 'Should a missing tax line show as 0.00 or be left out?'],
    ['api#52 shows the ceiling as a constant; do you want it per account before the next push or after merge?', 'Do you want it per account before the next push or after merge?'],
    ['Which cursor?', 'Which cursor?'],
    ['Is it A? I think so. And is it B?', 'Is it B?'],
    ['Review hand-off', ''],
    ['', ''],
  ];
  for (const [text, want] of cases) assert.strictEqual(u.questionIn(text), want, text);
});

test('sessionSentence: what the session wants in its own words, never "Reply to the session"', () => {
  const s = (over = {}, tr = {}) => ({ id: 's1', name: 'proj-1-1', transcript: { title: '', lastText: '', lastPrompt: '', ...tr }, ...over });
  const cases = [
    [{ kind: 'waiting', title: "Approve the session's permission request" }, s({ detail: 'permission prompt: Bash(make deploy)' }, { title: 'QA' }), { text: 'Wants permission: Bash(make deploy)', sub: 'QA' }],
    [{ kind: 'waiting', title: "Approve the session's permission request" }, s({ waitingFor: 'permission' }, { title: 'QA' }), { text: 'Wants your permission to go on with “QA”', sub: '' }],
    [{ kind: 'waiting', title: 'Answer the session' }, s({}, { title: 'Round 1', lastText: 'Done with three.\nShould the tax line be nullable?' }), { text: 'Should the tax line be nullable?', sub: 'Round 1' }],
    [{ kind: 'turn', title: 'Reply to the session' }, s({}, { title: 'QA totals', lastText: 'QA passed on 14 of 15. JPY is 1 yen off.' }), { text: 'Finished its turn on “QA totals” and waits for your reply', sub: '' }],
    [{ kind: 'turn', title: 'Reply to the session' }, s({}, { title: 'Mailer templates' }), { text: 'Finished its turn on “Mailer templates” and waits for your reply', sub: '' }],
    [{ kind: 'waiting', title: 'Answer the session', detail: 'Round 1 fixes' }, null, { text: 'Asks you a question in “Round 1 fixes”', sub: '' }],
    [{ kind: 'turn', title: 'Reply to the session' }, s({}, { lastPrompt: 'tidy the fixtures' }), { text: 'Waits for your reply after “tidy the fixtures”', sub: '' }],
    [{ kind: 'turn', title: 'Reply to the session' }, s(), { text: 'Finished its turn and waits for your reply', sub: '' }],
    [{ kind: 'turn', title: 'Reply to the session', key: 'PROJ-1' }, s({}, { lastText: 'All **12** done.' }), { text: 'Finished its turn and waits for your reply', sub: '' }],
    [{ kind: 'waiting', title: 'Answer the session' }, null, { text: 'Waits for your answer', sub: '' }],
    [{ kind: 'turn' }, s({}, { lastMessage: 'I can go two ways here. Should I keep the cursor by id\nor switch to created_at, which is stable?' }), { text: 'Should I keep the cursor by id or switch to created_at, which is stable?', sub: '' }],
    [{ kind: 'waiting', title: 'Answer the session' }, s({}, { title: 'Round 1', lastMessage: 'Pick one of the two layouts below.' }), { text: 'Asks you a question in “Round 1”', sub: '' }],
  ];
  for (const [a, session, want] of cases) {
    const { text, sub } = u.sessionSentence(a, session);
    assert.deepStrictEqual({ text, sub }, want, want.text);
    assert.doesNotMatch(u.sessionSentence(a, session).text, /^(Reply to|Answer) the session/);
  }
  // a session at an explicit prompt asks, even when its message holds no question mark
  const it = { path: '/s/P', key: 'PROJ-1', kind: 'ticket', step: { word: 'Answer', actor: 'you', tone: 'you' } };
  const waiting = { id: 'w', kind: 'waiting', state: 'open', workspace: '/s/P', key: 'PROJ-1', session: 's1', title: 'Answer the session' };
  const row = u.rows([waiting], [it], { sessions: [s({}, { title: 'Round 1', lastMessage: 'Pick one of the two layouts below.' })], now: NOW }).groups[0].rows[0];
  assert.deepStrictEqual([row.text, row.verb], ['Asks you a question in “Round 1”', 'Answer']);
  // H18: the row of a permission wait says what it wants and the verb that does it, read from its session
  const perm = u.rows([waiting], [it], { sessions: [s({ detail: 'permission prompt: Bash(git push origin me/KEY-9)' }, { title: 'Round 1' })], now: NOW }).groups[0].rows[0];
  assert.deepStrictEqual([perm.text, perm.verb], ['Wants permission: Bash(git push origin me/KEY-9)', 'Allow or deny']);
});

test('a message that asks nothing: a made sentence on the row, never its cut tail; the whole message when open', () => {
  const said = 'Each one reported loading **12 plugins**:\n- `proj-1-2`\n- proj-9-3\n\nThat covers the [sandbox](https://example.test/x) skill and its referen';
  const session = { id: 's1', name: 'proj-1-1', transcript: { title: 'Plugin audit', lastText: said } };
  const got = u.sessionSentence({ kind: 'turn', title: 'Reply to the session' }, session);
  assert.deepStrictEqual(got, { text: 'Finished its turn on “Plugin audit” and waits for your reply', sub: '', asks: false,
    full: 'Each one reported loading 12 plugins:\nproj-1-2\nproj-9-3\nThat covers the sandbox skill and its referen' });
  const asked = u.sessionSentence({ kind: 'turn' }, { transcript: { title: 'T', lastText: 'Two ways.\n- **A** keeps it\n- B drops it\n\nWhich one do you want?' } });
  assert.deepStrictEqual([asked.text, asked.asks, asked.full], ['Which one do you want?', true, 'Two ways.\nA keeps it\nB drops it\nWhich one do you want?']);
  assert.strictEqual(u.plainText('Loaded: - a-1 - b-2 - **c-3** had unsent text'), 'Loaded: a-1, b-2, c-3 had unsent text');
  const item = { path: '/s/P', key: 'PROJ-1', kind: 'ticket', step: { word: 'Your turn', actor: 'you', tone: 'you' } };
  const turn = { id: 't1', kind: 'turn', state: 'open', workspace: '/s/P', key: 'PROJ-1', session: 's1', title: 'Reply to the session' };
  const question = { id: 'q1', kind: 'turn', state: 'open', key: 'PROJ-2', session: 's2', title: 'Reply to the session' };
  const r = u.rows([turn, question], [item], { sessions: [session, { id: 's2', transcript: { lastText: 'Done. Ship it now?' } }], now: NOW });
  assert.deepStrictEqual(r.groups.flatMap(g => g.rows).map(x => [x.id, x.verb, x.text, 'asks' in x]).sort(), [
    ['q1', 'Answer', 'Ship it now?', false], ['t1', 'Reply', 'Finished its turn on “Plugin audit” and waits for your reply', false]]);
});

test('a turn that ended asking nothing on work that can merge is a Merge row that lands on the PRs', () => {
  const turn = { id: 't', kind: 'turn', state: 'open', workspace: '/s/P', key: 'PROJ-1', session: 's1', since: iso(HOUR) };
  const sessions = [{ id: 's1', name: 'proj-1-1', transcript: { title: 'PROJ-1', lastText: 'All done here.' } }];
  const row = step => u.rows([turn], [{ path: '/s/P', key: 'PROJ-1', kind: 'ticket', step }], { sessions, now: NOW }).groups[0].rows[0];
  for (const [step, want] of [
    [{ word: 'Decide', actor: 'you', tone: 'you', primary: 'merge-run' }, ['Merge', 'Finished its turn: its PRs can merge', "Opens PROJ-1's PRs pane"]],
    [{ word: 'Reply', actor: 'you', tone: 'you', primary: 'answer-ask' }, ['Reply', 'Finished its turn and waits for your reply', "Opens PROJ-1 with the keyboard in its agent's composer"]],
  ]) { const r = row(step); assert.deepStrictEqual([r.verb, r.text, r.tip], want, step.primary); }
});

test('a real ask leads its workspace; a row that asks nothing comes last, whatever its age', () => {
  const item = { path: '/s/P', key: 'PROJ-1', kind: 'ticket', step: { word: 'Your turn', actor: 'you', tone: 'you' } };
  const turn = { id: 't', kind: 'turn', state: 'open', workspace: '/s/P', key: 'PROJ-1', session: 's1', since: iso(4 * HOUR) };
  const question = { id: 'q', kind: 'decision', source: 'asks', state: 'open', workspace: '/s/P', key: 'PROJ-1', title: 'Where should it go?', since: iso(HOUR) };
  const merge = { id: 'm', kind: 'merge', state: 'open', workspace: '/s/P', key: 'PROJ-1', title: 'Merge api#1', since: iso(37 * HOUR) };
  const sessions = [{ id: 's1', name: 'proj-1-1', transcript: { title: 'PROJ-1', lastText: 'All done here.' } }];
  const g = u.rows([turn, question, merge], [item], { sessions, now: NOW }).groups[0];
  assert.deepStrictEqual(g.rows.map(r => [r.id, r.verb]), [['q', 'Answer'], ['m', 'Merge'], ['t', 'Reply']]);
  assert.strictEqual(g.rows[2].text, 'Finished its turn and waits for your reply', 'the row does not quote its own name');
  // the inventory leads the workspace with the ask Home's row leads with
  const sh = require('../web/shellutil.js');
  const inv = [{ ...turn, message: 'All done here.' }, question, merge];
  assert.deepStrictEqual([sh.sortAsks(inv)[0].id, u.rows(inv, [item], { sessions, now: NOW }).groups[0].rows[0].id], ['q', 'q']);
  const opening = u.sessionSentence({ kind: 'turn' }, { transcript: { title: 'Each one reported loading…', lastMessage: 'Each one reported loading 12 plugins. Nothing else changed.' } }, 'PROJ-9');
  assert.strictEqual(opening.text, 'Finished its turn and waits for your reply', 'nor the opening of the message printed under it');
  assert.strictEqual(u.sessionSentence({ kind: 'turn' }, { transcript: { title: 'Mailer templates', lastText: 'Done.' } }, 'PROJ-9').text, 'Finished its turn on “Mailer templates” and waits for your reply');
  const whole = u.sessionSentence({ kind: 'turn' }, { transcript: { lastText: 'Cut at a wor…', lastMessage: 'Cut at a word boundary by the server no more.' } });
  assert.strictEqual(whole.full, 'Cut at a word boundary by the server no more.', 'the whole message wins over the snippet');
});

test('nextRows: the workspace\'s other rows first, else the rows that follow; trend counts its active days', () => {
  const groups = [{ name: 'A', rows: [{ id: 'a1' }, { id: 'a2' }, { id: 'a3' }, { id: 'a4' }] }, { name: 'B', rows: [{ id: 'b1' }] }, { name: 'C', rows: [{ id: 'c1' }] }, { name: 'D', rows: [{ id: 'd1' }] }];
  const cases = [
    ['a2', { own: true, name: 'A', rows: ['a1', 'a3'] }],
    ['b1', { own: false, name: '', rows: ['c1', 'd1'] }],
    ['d1', { own: false, name: '', rows: [] }],
    ['zz', { own: false, name: '', rows: [] }],
  ];
  for (const [id, want] of cases) { const got = u.nextRows(groups, id); assert.deepStrictEqual({ ...got, rows: got.rows.map(r => r.id) }, want, id); }
  const t = u.trend({ day: '2026-03-10', days: [{ day: '2026-03-10', shipped: 2 }, { day: '2026-03-01', shipped: 1 }] }, 30);
  assert.deepStrictEqual([t.active, t.total, t.points.length, t.active < u.SPARSE_DAYS], [2, 3, 30, true]);
});

test('fold: a long message folds at a sentence end, and More has the rest', () => {
  const text = 'One sentence here. '.repeat(60).trim();
  const f = u.fold(text, 700);
  assert.ok(f.head.endsWith('here.') && f.head.length <= 700 && f.rest.startsWith('One sentence'));
  assert.strictEqual(`${f.head} ${f.rest}`, text);
  assert.deepStrictEqual(u.fold('Short.', 700), { head: 'Short.', rest: '' });
});

test('detailOf: the open row prints each fact once', () => {
  const para = 'The reviewer wants the cursor opaque, which breaks two callers.';
  const cases = [
    ['a question lifted from its message: the message without it',
      { text: 'How should I proceed?', full: `2 decisions: ${para} How should I proceed?`, sub: para }, { decisions: [para, 'Second one?'], context: ['api#41', para] },
      { lead: 'How should I proceed?', body: '', sub: '', ctx: ['api#41'] }],
    ['a clipped sentence gives way to the whole text',
      { text: 'A long title that was cut…', full: 'A long title that was cut at a word and goes on.', sub: 'detail' }, { context: ['detail', 'rev-b'] },
      { lead: 'A long title that was cut at a word and goes on.', body: '', sub: 'detail', ctx: ['rev-b'] }],
    ['a made sentence keeps the message as its body',
      { text: 'Finished its turn on “QA” and waits for your reply', full: 'QA passed on 14 of 15.\nJPY is 1 yen off.', sub: '' }, { context: ['proj-1-4', 'QA passed on 14 of 15.', 'proj-1-4'], drop: ['proj-1-4'] },
      { lead: 'Finished its turn on “QA” and waits for your reply', body: 'QA passed on 14 of 15.\nJPY is 1 yen off.', sub: '', ctx: [] }],
    ['the same fact in sub and context prints once',
      { text: 'Fix CI on api#41', sub: '2 behind their base' }, { context: ['api#41', '2 behind their base', 'rev-b', 'Rev-b'] },
      { lead: 'Fix CI on api#41', body: '', sub: '2 behind their base', ctx: ['rev-b'] }],
  ];
  for (const [name, row, opts, want] of cases) assert.deepStrictEqual(u.detailOf(row, opts), want, name);
  const two = u.detailOf({ text: 'How should I proceed?', full: '2 decisions:\n**The reviewer** wants the cursor\nopaque. How should I proceed?' }, { decisions: ['The reviewer wants the cursor opaque.', 'Second?'] });
  assert.strictEqual(two.body, '', 'a decision printed under the row is not printed over it, whatever its markdown or line breaks');
  const long = 'The reviewer wants the cursor opaque and the page size capped at one hundred rows for every list.';
  const cutCopy = u.detailOf({ text: 'How should I handle round 11?', full: `2 decisions: ${long.slice(0, 60)}…` }, { decisions: [long, 'Second one?'] });
  assert.strictEqual(cutCopy.body, '', 'nor a cut copy of it behind "2 decisions:"');
  assert.strictEqual(u.detailOf({ text: 'Before the push or after?', full: 'Round 11 is four bot comments; before the push or after?' }).body, 'Round 11 is four bot comments.', 'the cut leaves a whole sentence');
});

test('sentenceOf: a merge says its facts, a gate its topics, a long ask its question', () => {
  const pip = u.pipOf(null, { url: 'https://github.com/acme/api/pull/41', reviewDecision: 'APPROVED', checks: 'green', mergeState: 'CLEAN' });
  const cases = [
    [{ kind: 'merge', title: 'Merge api#41' }, { pips: [pip] }, { text: 'api#41 can merge', sub: 'approved · checks green · no conflicts' }],
    [{ kind: 'merge', title: 'Merge api#41' }, {}, { text: 'Merge api#41', sub: '' }],
    [{ kind: 'gate', title: 'Decide the gate', detail: 'the plan · the cursor' }, {}, { text: 'Gate: decide the plan, the cursor', sub: '' }],
    [{ kind: 'handoff', title: 'Review hand-off', detail: '12 open comments' }, {}, { text: 'The hand-off is ready for your review', sub: '12 open comments' }],
    [{ kind: 'question', source: 'asks', title: 'Round 11 is four bot comments. Before the next push or after merge?' }, {}, { text: 'Before the next push or after merge?', sub: '', full: 'Round 11 is four bot comments. Before the next push or after merge?' }],
    [{ kind: 'question', source: 'asks', title: 'Done with the pass. Open items:\n- rename the flag\n- drop the old route\n- add the test\n\nShould I do all three now?' }, {},
      { text: 'Should I do all three now?', sub: '', full: 'Done with the pass. Open items: - rename the flag - drop the old route - add the test Should I do all three now?' }],
    [{ kind: 'answer', title: "Answer rev-b's 2 threads on web#88" }, {}, { text: "Answer rev-b's 2 threads on web#88", sub: '' }],
    [{ kind: 'rereview', title: 'Re-review lib#236', detail: 'rev-b answered 2 of your threads' }, {}, { text: 'Re-review lib#236', sub: 'rev-b answered 2 of your threads' }],
  ];
  for (const [a, ctx, want] of cases) assert.deepStrictEqual(u.sentenceOf(a, ctx), want, a.title);
});

test('a long ask: a clean clamp on the row, the whole text when open', () => {
  const long = 'The exporter now streams rows in batches of five hundred. ' + 'It keeps the old column order so that the finance sheet does not break. '.repeat(4) + 'It also needs a new index on the invoices table';
  const row = u.sentenceOf({ kind: 'question', source: 'asks', title: long }, {});
  assert.ok(row.text.length <= 162 && row.text.endsWith('. …') && long.startsWith(row.text.slice(0, -2)), row.text);
  assert.strictEqual(row.full, long);
  assert.strictEqual(u.clip('one two three four five six seven eight nine ten eleven twelve', 30), 'one two three four five six…');
  assert.strictEqual(u.clip('Short.', 30), 'Short.');
  const said = 'Done. ' + 'word '.repeat(60) + 'end?';
  const s = u.sessionSentence({ kind: 'turn' }, { transcript: { title: 'T', lastText: said } });
  assert.ok(s.text.endsWith('…') && !/\s…$/.test(s.text) && s.text.length <= 160 && s.full === said.replace(/\s+/g, ' ').trim());
});

test('dedupe: a merged workspace asks for no reply; startOf says a start that ended', () => {
  const done = item('M', { step: step('Done', 'none', 'done') });
  const asks = [ask('derived:turn:m', 'M', { kind: 'turn', source: 'derived' }), ask('m-q', 'M', { kind: 'question', source: 'asks' }), ask('derived:turn:n', 'N', { kind: 'turn', source: 'derived' })];
  assert.deepStrictEqual(u.dedupe(asks, [done, item('N')]).map(a => a.id), ['m-q', 'derived:turn:n']);
  assert.deepStrictEqual(u.startOf('PROJ-1', [{ ticket: 'PROJ-1', state: 'exited' }]), { label: 'Start again…', where: 'its last session ended before a workspace was made' });
  assert.deepStrictEqual(u.startOf('PROJ-1', [{ ticket: 'PROJ-2', state: 'exited' }]), { label: 'Start session…', where: 'no workspace or session yet' });
  assert.deepStrictEqual(u.glance([item('main', { kind: 'project' }), withAsks(item('repo', { kind: 'project' }), ask('r', 'repo'))], { now: NOW }).idle, []);
});

test('nameOf and destOf: every row has a name and a destination, never an internal key', () => {
  const ticket = item('PROJ-1', { stage: stage('implement') });
  assert.strictEqual(u.nameOf(ask('a', 'PROJ-1'), ticket), 'PROJ-1');
  assert.strictEqual(u.nameOf({ key: '~reviews', title: 'Review media#93 for author-a' }, null), 'media#93');
  assert.strictEqual(u.nameOf({ key: 'PROJ-9', title: 'Decide the gate' }, null), 'PROJ-9');
  assert.strictEqual(u.nameOf({ key: '', title: 'Reply to tools-1', askedBy: 'tools-1' }, null, { transcript: { title: 'Set up the plugins' } }), 'Set up the plugins');
  assert.strictEqual(u.nameOf({ key: '', title: 'Reply to tools-1', askedBy: 'tools-1' }, null, null), 'tools');
  const dests = [
    [{ kind: 'question' }, "Opens PROJ-1 with the keyboard in its agent's composer"], [{ kind: 'decision', questions: ['Which way?'] }, "Opens PROJ-1's plan, where the decision is"], [{ kind: 'decision' }, "Opens PROJ-1 with the keyboard in its agent's composer"],
    [{ kind: 'handoff' }, "Opens PROJ-1's hand-off beside the change"], [{ kind: 'merge' }, "Opens PROJ-1's PRs pane"], [{ kind: 'answer' }, "Opens PROJ-1's PRs pane"],
    [{ kind: 'conflict' }, "Opens PROJ-1's PRs pane"], [{ kind: 'drafts' }, "Opens PROJ-1's draft comments"], [{ kind: 'signin' }, "Opens PROJ-1's Env pane, on the sign-in"],
  ];
  for (const [a, want] of dests) assert.strictEqual(u.destOf({ ...a, workspace: ticket.path }, ticket, 'PROJ-1'), want, a.kind);
  assert.strictEqual(u.destOf({ kind: 'turn', source: 'derived', workspace: '' }, null, 'Set up the plugins'), 'Attaches the terminal of Set up the plugins');
  assert.strictEqual(u.destOf({ kind: 'review', workspace: '', act: { label: 'Open ↗' } }, null, 'media#93'), 'Open media#93 on GitHub: no workspace holds it');
  assert.strictEqual(u.destOf({ kind: 'review', workspace: '/r/1' }, { kind: 'review-request' }, 'media#93'), 'Opens the review request of media#93');
});

test('rows: grouped per workspace, ranked by what is blocked, stopped agents first, the gate deduped', () => {
  const stopped = item('S', { step: step('Stopped', 'none', 'fail', 'Resume the agent'), status: 'claude exited · kept', since: iso(5 * HOUR), stage: stage('implement'), title: 'Nightly QA' });
  const a1 = ask('merge', 'A', { kind: 'merge', title: 'Merge api#41', since: iso(35 * HOUR) }), a2 = ask('threads', 'A', { kind: 'answer', title: "Answer rev-b's 2 threads on web#88", since: iso(27 * HOUR) });
  const b1 = ask('s-q', 'B', { kind: 'decision', source: 'asks', title: 'Which cursor?', since: iso(6 * HOUR) }), b2 = ask('derived:gate:B', 'B', { kind: 'gate', source: 'derived', since: iso(6 * HOUR) });
  const c1 = ask('c-turn', 'C', { kind: 'turn', source: 'derived', title: 'Reply to the session', session: 's-c', since: iso(HOUR) });
  const d1 = ask('d-hand', 'D', { kind: 'handoff', title: 'Review hand-off', since: iso(10 * 60000) }), d2 = ask('d-q', 'D', { kind: 'question', source: 'asks', title: 'Ship it?', since: iso(3 * HOUR) });
  const loose = ask('rv', '', { key: '~reviews', kind: 'review', title: 'Review media#93 for author-a', since: iso(20 * HOUR), act: { label: 'Open ↗' } });
  const env = ask('e-turn', 'E', { kind: 'turn', source: 'derived', holdsOthers: 2, since: iso(60000) });
  const asks = [a1, a2, b1, b2, c1, d1, d2, loose, env];
  const items = [stopped, withAsks(item('A'), a1, a2), withAsks(item('B', { step: step('Stopped', 'none', 'fail') }), b1, b2), withAsks(item('C'), c1), withAsks(item('D'), d1, d2), withAsks(item('E'), env), item('Z')];
  const sessions = [{ id: 's-c', transcript: { title: 'Mailer', lastText: 'Which template do you want?' } }];
  const r = u.rows(asks, items, { sessions, now: NOW });
  assert.deepStrictEqual([r.asks, r.stopped, u.counts(items, asks, { now: NOW }).stopped], [8, 2, 2], 'the head counts what the bar counts: a stopped agent is Stopped, its asks open or not (N-M1)');
  assert.deepStrictEqual(r.groups.map(g => [g.name, g.tier, g.state, g.rows[0].verb, g.rows[0].text, g.more]), [
    ['S', -1, 'stopped', 'Resume', 'Agent stopped · during Implement', 0],
    ['B', -1, 'stopped', 'Resume', 'Agent stopped', 1],
    ['E', 0, 'you', 'Reply', 'Finished its turn and waits for your reply', 0],
    ['D', 0, 'you', 'Answer', 'Ship it?', 1],
    ['C', 0, 'you', 'Answer', 'Which template do you want?', 0],
    ['A', 1, 'you', 'Answer', "Answer rev-b's 2 threads on web#88", 1],
    ['media#93', 1, 'you', 'Review', 'Review media#93 for author-a', 0],
  ]);
  assert.deepStrictEqual(r.groups.find(g => g.name === 'D').rows.map(x => x.id), ['d-q', 'd-hand']);
  assert.deepStrictEqual(r.groups.find(g => g.name === 'B').rows.map(x => [x.id, x.verb]), [['stopped:/s/B', 'Resume'], ['s-q', 'Answer']], 'a stopped workspace leads with Resume, its ask under it');
  const review = item('RV', { kind: 'review', step: step('Stopped', 'none', 'fail') });
  assert.deepStrictEqual([u.rows([], [review], { now: NOW }).stopped, u.counts([review], [], { now: NOW }).total], [0, 0], 'a review space is in neither count');
  assert.deepStrictEqual(r.groups.find(g => g.name === 'A').rows.map(x => [x.id, x.verb, x.tier]), [['threads', 'Answer', 1], ['merge', 'Merge', 2]]);
  assert.ok(r.groups.every(g => g.rows.every(x => x.tip && x.name && x.text)), 'every row has a destination, a name and a sentence');
  const flat = u.flat(r.groups, new Set(['/s/A']));
  assert.deepStrictEqual(flat.map(x => [x.row.id, x.sub]), [['stopped:/s/S', false], ['stopped:/s/B', false], ['e-turn', false], ['d-q', false], ['c-turn', false], ['threads', false], ['merge', true], ['rv', false]]);
});

test('pipOf, prPips and askPips: a PR as its checks and review pips', () => {
  const row = (n, over = {}) => ({ url: `https://github.com/acme/api/pull/${n}`, title: 'PROJ-1: Fix it', reviewDecision: 'REVIEW_REQUIRED', checks: 'green', mergeState: 'BLOCKED', reasons: [], ticket: 'PROJ-1', ...over });
  const cases = [
    [row(1, { reviewDecision: 'APPROVED', mergeState: 'CLEAN' }), ['api#1', 'green', 'approved', false, 0]],
    [row(2, { checks: 'red', mergeState: 'DIRTY', reasons: [{ code: 'unanswered', n: 4, who: ['rev-b'] }, { code: 'conflict' }] }), ['api#2', 'red', 'waiting', true, 4]],
    [row(3, { checks: 'running', reviewDecision: 'CHANGES_REQUESTED' }), ['api#3', 'running', 'changes', false, 0]],
    [row(4, { draft: true, checks: 'none' }), ['api#4', 'none', 'draft', false, 0]],
    [row(5, { state: 'MERGED' }), ['api#5', 'green', 'merged', false, 0]],
  ];
  for (const [r, want] of cases) { const p = u.pipOf(null, r); assert.deepStrictEqual([p.ref, p.checks, p.review, p.conflict, p.threads], want); }
  assert.strictEqual(u.pipOf(null, cases[1][0]).tip, 'api#2 · PROJ-1: Fix it: not approved yet · checks failing · conflict · 4 threads unanswered from rev-b');
  const it = item('PROJ-1', { ticket: { repos: [{ name: 'api', pr: { url: 'https://github.com/acme/api/pull/1', number: 1, state: 'OPEN', ci: 'red' } }, { name: 'web' }, { name: 'lib', pr: { url: 'https://github.com/acme/lib/pull/7', ci: 'green' } }] } });
  const inbox = { mine: [row(1, { reviewDecision: 'APPROVED' })], requested: [{ url: 'https://github.com/acme/media/pull/93', checks: 'green' }] };
  assert.deepStrictEqual(u.prPips(it, inbox).map(p => [p.ref, p.checks, p.review]), [['api#1', 'green', 'approved'], ['lib#7', 'green', 'waiting']]);
  assert.deepStrictEqual(u.askPips({ kind: 'merge', title: 'Merge api#1' }, it, inbox).map(p => p.ref), ['api#1']);
  assert.deepStrictEqual(u.askPips({ kind: 'answer', title: 'Answer the threads' }, it, inbox).map(p => p.ref), ['api#1', 'lib#7']);
  assert.deepStrictEqual(u.askPips({ kind: 'question', title: 'Which cursor?' }, it, inbox), []);
  const many = { ticket: { repos: ['api', 'web', 'lib'].map((r, i) => ({ pr: { url: `https://github.com/acme/${r}/pull/${i + 1}` } })) } };
  const read = { mine: [{ url: 'https://github.com/acme/api/pull/1', reasons: [{ code: 'unanswered', n: 2 }] }, { url: 'https://github.com/acme/web/pull/2', checks: 'red' }, { url: 'https://github.com/acme/lib/pull/3', reasons: [{ code: 'unanswered', n: 1 }] }] };
  const about = [['answer', "Answer rev-b's comment on 2 PRs", ['api#1', 'lib#3']], ['ci', 'Fix CI', ['web#2']], ['conflict', 'Rebase', ['api#1', 'web#2', 'lib#3']], ['review', 'Review them', ['api#1', 'web#2', 'lib#3']]];
  assert.deepStrictEqual(u.askPips({ kind: 'answer', title: "Answer rev-b's comment on 2 PRs", detail: 'api#1, web#2' }, many, read).map(p => p.ref), ['api#1', 'web#2'], 'the PRs its detail names: one count');
  for (const [kind, title, want] of about) assert.deepStrictEqual(u.askPips({ kind, title }, many, read).map(p => p.ref), want, `${kind}: the PRs it is about, all of them when none tells`);
  assert.deepStrictEqual(u.askPips({ kind: 'review', title: 'Review media#93 for author-a' }, null, inbox).map(p => p.ref), ['media#93']);
});

test('nowLine says what a workspace does now, from one source', () => {
  const cases = [
    [item('A', { step: step('Stopped', 'none', 'fail', 'Resume the agent'), since: iso(5 * HOUR) }), 'Agent stopped · 5h ago'],
    [item('A2', { step: step('Stopped', 'none', 'fail', 'Start a new session'), stage: stage('review'), since: iso(18 * DAY) }), 'No agent session at Review · Nov 22'],
    [withAsks(item('B', { step: step('Working', 'agent', 'work'), agentWorking: true }), ask('b', 'B'), ask('b2', 'B')), '2 asks for you'],
    [item('C', { step: step('Working', 'agent', 'work'), stage: stage('implement'), sess: { rows: [{ state: 'work', age: '4m', tip: 'c-1 (Wire the tax lines): Working' }] } }), 'Agent working at Implement · Wire the tax lines · 4m ago'],
    [item('D', { step: step('Working', 'agent', 'work'), status: 'Your turn' }), 'Agent working'],
    [item('E', { step: step('Watching', 'others', 'idle', 'Waiting on CI and reviewers · 1 PR open'), since: iso(2 * DAY) }), 'Waiting on CI and reviewers · 1 PR open'],
    [item('F', { step: step('Done', 'none', 'done') }), 'Merged: clean it up when you like'],
    [item('G', { since: iso(9 * DAY), parked: true, card: { lane: 'staging' } }), 'Quiet · 9d'],
    [item('G2', { since: iso(9 * DAY), parked: true, card: { lane: 'parked' } }), 'Parked'],
    [item('H', { since: iso(3 * HOUR) }), 'Idle for 3h'],
  ];
  for (const [it, want] of cases) assert.strictEqual(u.nowLine(it, NOW), want, it.key);
  const at = item('A3', { step: step('Stopped', 'none', 'fail', 'Resume the agent'), stage: stage('review'), since: iso(5 * HOUR) });
  assert.deepStrictEqual([u.nowLine(at, NOW), u.nowLine(at, NOW, { stage: false })], ['Agent stopped · during Review · 5h ago', 'Agent stopped · 5h ago'], 'a fleet line has the stage beside it, so its text leaves it out');
  assert.strictEqual(u.lanes([at], { now: NOW }).lanes.flatMap(l => l.chips)[0].brief, 'Agent stopped · 5h ago');
});

test('lanes: every workspace once in its stage, coloured by who acts, parked only on request', () => {
  const items = [
    item('PROJ-2', { stage: stage('implement'), step: step('Working', 'agent', 'work'), agentWorking: true }),
    withAsks(item('PROJ-10', { stage: stage('implement') }), ask('q', 'PROJ-10')),
    item('PROJ-1', { stage: stage('implement'), step: step('Stopped', 'none', 'fail') }),
    item('PROJ-3', { stage: stage('ship'), step: step('Watching', 'others', 'idle') }),
    item('PROJ-4', { stage: stage('research'), parked: true }),
    item('rv', { kind: 'review', stage: { cur: 'yours' } }), item('nt-x', { stage: null }), item('hidden', { hidden: true, stage: stage('qa') }),
    item('PROJ-5', { stage: stage('ship'), step: step('Done', 'none', 'done') }), item('proj', { kind: 'project', step: step('Watching', 'others', 'idle') }),
  ];
  const f = u.lanes(items, { now: NOW });
  assert.deepStrictEqual(f.lanes.map(l => [l.label, l.chips.map(c => `${c.name}:${c.state}${c.working ? '*' : ''}`)]), [
    ['Research', ['nt-x:idle']], ['Plan', []], ['Implement', ['PROJ-1:stopped', 'PROJ-10:you', 'PROJ-2:agent*']], ['QA', []], ['Review', []], ['Ship', ['PROJ-3:others']],
  ]);
  assert.deepStrictEqual([f.total, f.parked, f.done, f.max], [5, 1, 1, 3]);
  const c = u.counts(items, [], { now: NOW }), g = u.glance(items, { now: NOW });
  assert.strictEqual(c.total, f.total + f.parked + f.done, 'the bar adds up to what the fleet shows, parks and lists as merged');
  assert.deepStrictEqual([g.others.map(i => i.key), g.done.map(i => i.key)], [['PROJ-3'], ['PROJ-5']], 'a review space and a project folder are in no segment');
  assert.deepStrictEqual(u.lanes(items, { now: NOW, parked: true }).lanes[0].chips.map(c => c.name), ['nt-x', 'PROJ-4']);
  assert.deepStrictEqual(f.lanes[2].chips.map(c => [c.tone, c.asks]), [['fail', 0], ['you', 1], ['work', 0]]);
});

test('ladder: open PRs by steps to merge, each on one rung, with its workspace', () => {
  const row = (repo, n, over = {}) => ({ url: `https://github.com/acme/${repo}/pull/${n}`, state: 'OPEN', checks: 'green', reasons: [], ticket: 'PROJ-' + n, ...over });
  const inbox = { mine: [row('api', 41, { reviewDecision: 'APPROVED' }), row('web', 88), row('api', 52, { checks: 'red' }), row('api', 38), row('api', 9, { state: 'MERGED' }), row('web', 7, { draft: true })] };
  const steps = r => ({ 41: { rung: 0, steps: [] }, 88: { rung: 1, steps: ['reply'] }, 52: { rung: 3, steps: ['ci', 'rebase', 'reply'] }, 38: { rung: 'reviewers', steps: [] } }[/(\d+)$/.exec(r.url)[1]]);
  const l = u.ladder(inbox, { steps, pathOf: key => (key === 'PROJ-41' ? '/s/PROJ-41' : '') });
  assert.strictEqual(l.open, 5);
  assert.deepStrictEqual(l.rungs.map(r => [r.label, r.prs.map(p => p.ref)]), [['Ready', ['api#41']], ['1 step', ['web#88']], ['2+ steps', ['api#52']], ['With reviewers', ['api#38']], ['Drafts', ['web#7']]]);
  assert.match(l.rungs[4].prs[0].tip, /To merge: mark it ready for review$/, 'a draft is yours, not the reviewers');
  assert.deepStrictEqual([l.rungs[0].prs[0].path, l.rungs[1].prs[0].path, l.rungs[2].prs[0].steps], ['/s/PROJ-41', '', ['fix CI', 'rebase', 'answer the comments']]);
  assert.ok(l.rungs[2].prs[0].tip.endsWith('To merge: fix CI, rebase, answer the comments'));
  assert.deepStrictEqual(u.ladder(null).open, 0);
});

test('trend: shipped per day, only when something shipped', () => {
  const history = { day: '2026-12-10', days: [{ day: '2026-12-10', shipped: 1 }, { day: '2026-12-08', shipped: 2 }, { day: '2026-11-01', shipped: 9 }] };
  const t = u.trend(history, 4);
  assert.deepStrictEqual(t, { points: [{ day: '2026-12-07', n: 0 }, { day: '2026-12-08', n: 2 }, { day: '2026-12-09', n: 0 }, { day: '2026-12-10', n: 1 }], total: 3, max: 2, active: 2 });
  assert.strictEqual(u.trend({ day: '2026-12-10', days: [{ day: '2026-12-10', shipped: 0 }] }), null);
  assert.strictEqual(u.trend(null), null);
});

test('targetOf, canStart, topicsOf, contextOf, replyTo and the composer', () => {
  const sessions = [{ id: 's1', name: 'proj-12-1', ticket: 'PROJ-12', agent: 'codex', state: 'waiting', tmux: { session: 'proj-12-1' } }, { id: 's2', ticket: 'PROJ-13', state: 'exited' }];
  assert.deepStrictEqual(u.targetOf({ key: 'PROJ-12' }, sessions), { session: 'proj-12-1', agent: 'codex', where: 'proj-12-1', words: 'the PROJ-12 agent' });
  assert.strictEqual(u.targetOf({ key: 'PROJ-13' }, sessions), null);
  assert.strictEqual(u.targetOf({ key: 'PROJ-13', source: 'asks' }, sessions).words, 'the PROJ-13 agent');
  assert.strictEqual(u.targetOf({ id: 'merge:PROJ-9', key: 'PROJ-9' }, []).agent, 'merge run');
  assert.strictEqual(u.sessionOf({ session: 's1' }, sessions).name, 'proj-12-1');
  assert.strictEqual(u.sessionOf({ session: '' }, sessions), null);
  assert.deepStrictEqual([u.canStart({ key: 'PROJ-13', status: 'research' }, sessions), u.canStart({ key: 'PROJ-12' }, sessions), u.canStart({ key: 'PROJ-13', status: 'merged' }, sessions)], [true, false, false]);
  assert.deepStrictEqual(u.topicsOf({ kind: 'gate', detail: 'the plan · the cursor' }), ['the plan', 'the cursor']);
  // startWhy is why Start stands off (w127d2): none for a ticket not on the board, '' when it can start
  for (const [name, ticket, want] of [
    ['not on the board: no Start to offer', null, null],
    ['no key: no Start to offer', { status: 'research' }, null],
    ['researching, nothing running: it starts', { key: 'PROJ-13', status: 'research' }, ''],
    ['its session running', { key: 'PROJ-12', status: 'implementing' }, 'A session of this ticket is already running'],
    ['merged', { key: 'PROJ-13', status: 'merged' }, 'The ticket is done'],
    ['done, with its session running', { key: 'PROJ-12', status: 'done' }, 'The ticket is done'],
  ]) assert.strictEqual(u.startWhy(ticket, sessions), want, name);
  assert.strictEqual(u.START_RUNNING, 'A session of this ticket is already running');
  assert.strictEqual(u.contextOf({ ref: 'R-04', askedBy: 'QA agent', detail: 'run 10' }), 'R-04 · QA agent · run 10');
  assert.strictEqual(u.agentWords(null), 'its agent');
  assert.match(u.replyTo({ key: '' }, null, ''), /^Reply to its agent/);
  const html = u.composerHTML({ ask: { id: 'a', key: 'PROJ-12' }, target: { agent: 'claude', where: 'proj-12-1', words: 'the PROJ-12 agent' } });
  assert.ok(html.includes('Reply to the PROJ-12 agent · claude in proj-12-1') && html.includes('data-act="reply-send"') && html.includes('data-act="reply-cancel"'));
  const sendOf = draft => /data-act="reply-send"( disabled)?/.exec(u.composerHTML({ ask: { id: 'a', key: 'PROJ-12' }, target: null, draft }))[1] || '';
  assert.deepStrictEqual(['', '  ', 'ok'].map(sendOf), [' disabled', ' disabled', ''], 'Send waits for text (Z5-19)');
});

test('stoppedVerb: Start session… where no session is left, Resume for one that stopped', () => {
  const cases = [
    [item('A', { step: step('Stopped', 'none', 'fail', 'Resume the agent') }), 'Resume'],
    [item('B', { step: step('Stopped', 'none', 'fail', 'Start a new session') }), 'Start session…'],
    [item('C', { step: { ...step('Stopped', 'none', 'fail', ''), primary: 'start' } }), 'Start session…'],
    [item('D', { step: { ...step('Sign in', 'none', 'fail', 'Sign in again, then resume'), primary: 'signin-resume' } }), 'Resume'],
    [item('E', { state: 'fail' }), 'Resume'],
  ];
  for (const [it, want] of cases) {
    assert.strictEqual(u.stoppedVerb(it), want, it.key);
    assert.strictEqual(u.stoppedRow(it, NOW).verb, want, it.key);
  }
  assert.match(u.stoppedRow(cases[1][0], NOW).tip, /starts a new session$/);
  const at = it => ({ ...it, stage: stage('review'), since: iso(3 * HOUR) });
  assert.deepStrictEqual(cases.slice(0, 4).map(([it]) => u.stoppedWords(at(it)).text), ['Agent stopped · during Review', 'No agent session at Review', 'No agent session at Review', 'Signed out · during Review: sign in again, then resume']);
  for (const [it] of cases) assert.ok(u.nowLine(at(it), NOW).startsWith(u.stoppedRow(at(it), NOW).text), 'the row and the fleet say the same words');
});

test('firstStep: one primary this setup can take, and a second way in', () => {
  const of = f => { const s = u.firstStep(f); return [s.primary.act, s.primary.label, s.secondary.label]; };
  assert.deepStrictEqual(of({ jira: true, ticketTool: true }), ['jira', 'Start a ticket workspace…', 'Open a folder…']);
  assert.deepStrictEqual(of({ ticketTool: true }), ['noticket', 'Start a ticket workspace…', 'Open a folder…']);
  assert.deepStrictEqual(of({}), ['connect', 'Set up ticket workspaces…', 'Open a folder…']);
  assert.ok(u.firstStep({}).line.length < 160 && u.firstStep({}).steps.length === 6);
});

test('offFleet: what the bar leaves out, in words', () => {
  const ws = (kind, extra) => ({ path: '/w/' + kind + Math.random(), kind, asks: [], ...extra });
  assert.deepStrictEqual(u.offFleet([ws('ticket'), ws('ticket')]).n, 0);
  const off = u.offFleet([ws('ticket'), ws('review'), ws('review-request'), ws('project'), ws('project', { archived: true })]);
  assert.deepStrictEqual([off.n, off.words], [3, '2 review spaces · 1 project']);
  assert.match(u.offFleet([ws('project')]).tip, /This one has none, so it is not in the bar/);
  assert.strictEqual(u.offFleet([ws('review'), ws('review', { card: { kind: 'main' } }), ws('review', { card: { kind: 'pr' } }), ws('review', { card: { kind: 'pr' } })]).words, '1 review space · 2 PR spaces · main', 'an ask space is named for what it is');
});

test('summary: the bar\'s numbers, with every Needs you place outside the fleet under You', () => {
  const items = [
    withAsks(item('T1'), ask('t1', 'T1')), item('T2', { step: step('Idle', 'none', 'idle') }),
    withAsks(item('R1', { kind: 'review' }), ask('r1', 'R1')), item('R2', { kind: 'review' }), item('P1', { kind: 'project' }),
  ];
  const asks = [ask('t1', 'T1'), ask('r1', 'R1'), ask('loose', '')];
  const s = u.summary(items, asks, { now: NOW });
  const n = Object.fromEntries(s.segments.map(x => [x.id, x.n]));
  assert.deepStrictEqual([n.you, n.idle, s.total, s.off.n, s.off.words, s.line], [3, 1, 4, 3, '2 review spaces · 1 project', '3 need you']);
  assert.match(s.segments.find(x => x.id === 'you').tip, /^You · 3: an ask waits for you, 2 of them outside the fleet\./);
  assert.deepStrictEqual(u.outsideOf(asks, items).sort(), ['/s/R1', 'loose:loose']);
  const g = u.rows(asks, items, { now: NOW }).groups;
  assert.deepStrictEqual([g.find(x => x.path === '/s/R1').state, g.filter(x => x.state === 'you').length], ['you', n.you], 'the You filter shows the rows the segment counts');
  assert.deepStrictEqual([u.summary([], []).line, u.summary([], []).segments.find(x => x.id === 'you').n, u.summary([item('A', { step: step('Idle', 'none', 'idle') })], []).line], ['No workspaces yet', 0, 'Nothing needs you']);
  assert.match(u.offFleet([item('R', { kind: 'review' })]).tip, /so it is not in the bar unless it asks you something\.$/);
});

test('segments: the last one says Parked, Quiet, or both, by what it holds', () => {
  const ws = (key, lane) => ({ path: '/w/' + key, key, kind: 'ticket', asks: [], parked: true, since: new Date(Date.now() - 9 * 86400000).toISOString(), card: { lane } });
  const last = items => u.segments(items).find(s => s.id === 'parked');
  assert.deepStrictEqual([last([ws('A', 'parked')]).label, last([ws('B', 'staging')]).label, last([ws('A', 'parked'), ws('B', 'staging')]).label, last([]).label], ['Parked', 'Quiet', 'Parked & quiet', 'Parked & quiet']);
  assert.strictEqual(last([ws('A', 'parked'), ws('B', 'staging')]).n, 2);
  const both = last([ws('A', 'parked'), ws('B', 'staging')]);
  assert.deepStrictEqual([both.rest, both.tip.startsWith('Parked & quiet · 2: 1 parked by you, 1 quiet (nothing moved for over 7 days).')], [{ parked: 1, quiet: 1 }, true]);
  assert.ok(last([ws('B', 'staging')]).tip.startsWith('Quiet · 1: nothing moved for over 7 days and nobody waits.'));
  assert.ok(last([ws('A', 'parked'), ws('C', 'parked')]).tip.startsWith('Parked · 2: parked by you; nothing runs until you take it up again. Click shows only these.'));
  assert.deepStrictEqual(u.lanes([ws('A', 'parked'), ws('B', 'staging')]).rest, { parked: 1, quiet: 1 });
  assert.deepStrictEqual(u.lanes([ws('A', 'parked'), ws('B', 'staging')], { parked: true }).rest, { parked: 0, quiet: 0 }, 'shown, so none left out');
  assert.deepStrictEqual([u.restWords({ parked: 2, quiet: 0 }), u.restWords({ parked: 0, quiet: 3 }), u.restWords({ parked: 2, quiet: 3 })], ['2 parked', '3 quiet', '2 parked · 3 quiet']);
});

test('stoppedWords: a stopped agent Resume cannot continue says why, with Start session…, as the restart dialog does', () => {
  const why = "the conversation's directory, ~/ws/PROJ-12/api, is gone, and claude --resume only continues it from there";
  const at = (cant, primary) => item('G', { step: { ...step('Stopped', 'none', 'fail', ''), primary }, stage: stage('implement'), since: iso(3 * HOUR),
    ticket: { status: 'implementing', resumeCant: cant, resumeWhy: cant ? why : '' } });
  const gone = at('no-directory', 'start');
  assert.deepStrictEqual(u.stoppedWords(gone), { verb: 'Start session…', start: true, text: "Can't resume · directory gone · during Implement", why });
  assert.strictEqual(u.stoppedRow(gone, NOW).verb, 'Start session…');
  assert.strictEqual(u.stoppedRow(gone, NOW).tip, `Opens G; its header's button starts a new session: ${why}`);
  assert.strictEqual(u.stoppedWords(at('no-session', 'start')).text, "Can't resume · no conversation · during Implement");
  assert.strictEqual(u.stoppedWords(at('', 'resume')).verb, 'Resume', 'one that can resume still says Resume');
  assert.ok(u.nowLine(gone, NOW).startsWith(u.stoppedRow(gone, NOW).text), 'the row and the fleet say the same words');
});

// w130a: where no word of a row's verb has room (Home under 240px: the Tree open beside it at 412, a
// window under ~330) the verb folds to its icon, so every verb a row can carry has one of the set, and
// one a row may come to carry later still folds to the row's "go".
test('verbIcon: every verb a row carries folds to an icon of the set', () => {
  const icons = require('../web/icons.js');
  const verbs = [...u.VERBS, u.START, u.RESUME];
  assert.deepStrictEqual(verbs.filter(v => !icons.has(u.verbIcon(v))), []);
  assert.deepStrictEqual(verbs.filter(v => u.verbIcon(v) === u.verbIcon('Something new')), []);
  assert.strictEqual(u.verbIcon('Something new'), 'chevron-right');
  assert.ok(icons.has(u.verbIcon('')));
});
