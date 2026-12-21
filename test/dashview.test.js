// Tests for web/dashutil.js's helpers of the Dashboard's two views and the Board's filters: the
// display states of a card's live sessions, the sections and columns a filter or a search shows, the
// cards each chip counts and what it says, what a search or a filter that shows nothing says, the day
// by the clock and the view the Dashboard opens on. Run with: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const {
  boardLanes, epicSections, boardColumns, sectionColumns, NO_EPIC, dashViews, FILTER_STATES, DAY_START,
  cardStates, inventoryStates, inventoryCounts, filterSections, filterCounts, filterLabel, filterTip, dayKey, initialView,
  searchKey, searchSections, noMatchText, shownTip, clearedNote,
} = require('../web/dashutil.js');
const wbprofile = require('../web/profile.js');
const PROFILE = require('./fixtures/profile.json'), PROFILE_OFF = require('./fixtures/profile-off.json');
// The profile the helpers read: the example's, everything on; withProfile runs fn under another.
wbprofile.set(PROFILE);
test.after(() => wbprofile.reset());
const withProfile = (p, fn) => { wbprofile.set(p); try { return fn(); } finally { wbprofile.set(PROFILE); } };

const NOW = Date.parse('2026-10-16T12:00:00Z');
const waiting = { id: 'w', state: 'waiting', agent: 'claude' };
const turn = { id: 't', state: 'idle', agent: 'claude', detail: 'your turn' };
const working = { id: 'k', state: 'working', agent: 'claude' };
const shell = { id: 'sh', state: 'idle', agent: 'shell', detail: 'shell' };
const exited = { id: 'x', state: 'exited', agent: 'claude' };
const card = (key, status, sessions = [], extra = {}) => ({ key, status, started: '2026-10-01', sessions, ...extra });
const widgets = { key: 'DEMO-1', summary: 'Widgets', type: 'Epic', epic: null };

// A board with an epic of yours (DEMO-1), its child in To Do, and the cards of no epic: tickets with
// sessions in each state, a ticket whose sessions all ended, sessions of no ticket and a To Do issue.
const board = () => ({
  sessions: [{ ...working, id: 'free' }, { ...exited, id: 'gone' }],
  tickets: [
    card('DEMO-30', 'implementing', [waiting, { ...working, id: 'k2' }], { parent: widgets }),
    card('DEMO-31', 'research', [turn, { ...exited, id: 'x2' }], { parent: widgets }),
    card('A-1', 'verifying', [{ ...working, id: 'k3' }, { ...working, id: 'k4' }]),
    card('A-2', 'awaiting-review', [shell]),
    card('A-3', 'done', [{ ...exited, id: 'x3' }], { completed: '2026-10-15' }),
    card('A-4', 'parked'),
  ],
  todo: { ok: true, issues: [{ key: 'DEMO-1', summary: 'Widgets', type: 'Epic', status: 'In Progress', category: 'indeterminate' },
    { key: 'A-9', summary: 'Do A-9', type: 'Story', status: 'Open', category: 'new' }] },
  epics: [{ key: 'DEMO-1', summary: 'Widgets', fetched: '2026-10-15T12:00:00Z', total: 3, done: 1,
    children: [{ key: 'DEMO-33', summary: 'Do DEMO-33', status: 'To Do', category: 'new', type: 'Story', assignee: 'Ada Example', onBoard: false }] }],
});

const lanesOf = data => boardLanes(data, { now: NOW });
// keysOf is a section's cards by lane, the lanes with none left out, a session of no ticket as s:<id>.
const keysOf = sec => Object.fromEntries([...sec.lanes].filter(([, items]) => items.length).map(([id, items]) => [id, items.map(i => (i.session ? 's:' + i.session.id : i.key))]));

test('names the Dashboard\'s views, the states the Board filters by, and where a day starts', () => {
  assert.deepStrictEqual(dashViews(), ['today', 'board', 'queue'], 'the pull requests to review are the Board\'s Review mode');
  withProfile(PROFILE_OFF, () => assert.deepStrictEqual(dashViews(), ['today', 'board'], 'the Queue only with a dev env, whose lock it shows'));
  assert.deepStrictEqual(FILTER_STATES, ['waiting', 'stopped', 'working'], 'one chip for what needs you, then Home\'s Stopped and Working');
  assert.deepStrictEqual(FILTER_STATES.map(s => require('../web/dashutil.js').chipLabel(s, 8)), ['need you', 'stopped', 'working'], 'the chip says the bucket\'s word');
  assert.strictEqual(require('../web/dashutil.js').chipLabel('waiting', 1), 'needs you');
  assert.strictEqual(DAY_START, '08:00');
});

test('reads the display states of a card\'s live sessions, the ended ones left out', () => {
  const [mixed, ended] = board().tickets;
  assert.deepStrictEqual(cardStates(mixed), ['waiting', 'working']);
  assert.deepStrictEqual(cardStates(ended), ['turn'], 'an exited session shows nothing');
  assert.deepStrictEqual(cardStates(card('A-2', 'verifying', [shell])), [], 'a plain shell never counts for a ticket');
  assert.deepStrictEqual(cardStates(card('A-2', 'verifying', [{ ...shell, state: 'working' }])), [], 'not even a busy one');
  assert.deepStrictEqual(cardStates({ session: working }), ['working'], 'a session of no ticket');
  assert.deepStrictEqual(cardStates({ session: { ...turn, detail: 'interrupted' } }), ['idle'], 'an interrupted claude is not at your turn');
  assert.deepStrictEqual(cardStates({ session: exited }), []);
  assert.deepStrictEqual(cardStates({ key: 'A-9', summary: 'Do A-9', status: 'Open', category: 'new' }), [], 'a To Do issue has no sessions');
  assert.deepStrictEqual(cardStates(card('A-4', 'parked', [null, undefined])), []);
  assert.deepStrictEqual(cardStates(null), []);
});

test('filters the sections to the cards of the states picked, any of them, dropping the sections left empty', () => {
  const data = board(), secs = epicSections(data, lanesOf(data));
  assert.deepStrictEqual(secs.map(s => s.key), ['DEMO-1', NO_EPIC]);
  const waits = filterSections(secs, new Set(['waiting']));
  assert.deepStrictEqual(waits.map(s => [s.key, s.count]), [['DEMO-1', 2]], 'the section of no epic has no card waiting');
  assert.deepStrictEqual(keysOf(waits[0]), { research: ['DEMO-31'], implementing: ['DEMO-30'] }, 'a session at your turn needs you as one waiting does');
  const union = filterSections(secs, ['working', 'turn']);
  assert.deepStrictEqual(union.map(s => [s.key, s.count]), [['DEMO-1', 2], [NO_EPIC, 2]]);
  assert.deepStrictEqual(union.map(keysOf), [{ research: ['DEMO-31'], implementing: ['DEMO-30'] }, { implementing: ['s:free'], verifying: ['A-1'] }],
    'a ticket or a session of no ticket with a session in one of the states, nothing else');
  assert.ok(union.every(s => s.lanes.get('todo').length === 0), 'To Do issues and epic children never show');
  assert.deepStrictEqual(filterSections(secs, ['waiting', 'turn', 'working']).flatMap(s => [...s.lanes.values()].flat()).length, 4);
  assert.strictEqual(filterSections(secs, new Set()), secs, 'no filter: the sections as they were');
  assert.strictEqual(filterSections(secs, ['idle', 'exited']), secs, 'states the Board does not filter by count for nothing');
  assert.deepStrictEqual(filterSections(secs, ['waiting'])[0].lanes.get('todo'), [], 'every lane is there, maybe empty');
  assert.strictEqual(secs[0].count, 3, 'the sections given are left as they were');
  assert.deepStrictEqual(filterSections(null, ['waiting']), []);
});

test('counts the cards each filter shows, not the sessions, and every card but To Do\'s', () => {
  const data = board(), secs = epicSections(data, lanesOf(data));
  assert.deepStrictEqual(filterCounts(secs), { waiting: 2, stopped: 0, working: 3, total: 8 },
    'A-1\'s two working sessions are one card; DEMO-30 counts as waiting and as working');
  assert.deepStrictEqual(filterCounts([]), { waiting: 0, stopped: 0, working: 0, total: 0 });
  const counts = filterCounts(secs);
  for (const st of FILTER_STATES) {
    const shown = filterSections(secs, [st]).reduce((n, s) => n + s.count, 0);
    assert.strictEqual(shown, counts[st], `the ${st} chip's number is what it shows`);
  }
});

// A board to search: tickets with titles, sessions named as Workbench names them and a PR, keys that
// start alike (AB-1, AB-12, AB-123); a To Do issue and an epic's child; and a session of no ticket.
const searchBoard = () => {
  const named = (name, s) => ({ ...s, tmux: { session: name } });
  return {
    sessions: [{ ...working, id: 'free', transcript: { title: 'Tidy the release notes' }, tmux: { session: 'web-3' } }],
    tickets: [
      card('DEMO-30', 'implementing', [named('DEMO-30-2', waiting)], { parent: widgets, title: 'Widget API' }),
      card('DEMO-31', 'research', [named('DEMO-31-1', turn)], { parent: widgets, title: 'Widget UI',
        repos: [{ name: 'web', pr: { url: 'https://github.com/example/web/pull/213', number: 213, state: 'OPEN' } }] }),
      card('AB-1', 'verifying', [named('AB-1-4', working)], { title: 'Fix the export', jira: { summary: 'Fix the CSV export' } }),
      card('AB-12', 'awaiting-review', [], { title: 'Export the report' }),
      card('AB-123', 'done', [], { completed: '2026-10-15', title: 'Old export' }),
    ],
    todo: { ok: true, issues: [{ key: 'DEMO-1', summary: 'Widgets', type: 'Epic', status: 'In Progress', category: 'indeterminate' },
      { key: 'AB-9', summary: 'Speed up the export', type: 'Story', status: 'Open', category: 'new' }] },
    epics: [{ key: 'DEMO-1', summary: 'Widgets', fetched: '2026-10-15T12:00:00Z', total: 3, done: 1,
      children: [{ key: 'DEMO-33', summary: 'Widget metrics', status: 'To Do', category: 'new', type: 'Story', assignee: 'Grace Example', onBoard: false }] }],
  };
};

// cardKeys are the cards of sections, in their order, a session of no ticket as s:<id>.
const cardKeys = secs => secs.flatMap(s => [...s.lanes.values()].flat().map(i => (i.session ? 's:' + i.session.id : i.key)));

test('searches the cards of every section and lane, To Do\'s too, by key, title, session name or PR, in any case', () => {
  const data = searchBoard(), secs = epicSections(data, lanesOf(data));
  const found = q => cardKeys(searchSections(secs, q));
  assert.deepStrictEqual(found('ab-12'), ['AB-12'], 'a key, in any case, is that card alone: not AB-123');
  assert.deepStrictEqual(found(' AB-1 '), ['AB-1'], 'nor AB-12, whose key starts the same');
  assert.deepStrictEqual(found('https://example.atlassian.net/browse/AB-1'), ['AB-1'], 'a link to an issue');
  assert.deepStrictEqual(found('export'), ['AB-9', 'AB-1', 'AB-12', 'AB-123'], 'a title, To Do\'s issue among them');
  assert.deepStrictEqual(found('CSV'), ['AB-1'], 'Jira\'s summary');
  assert.deepStrictEqual(found('Widget'), ['DEMO-33', 'DEMO-31', 'DEMO-30'], 'an epic\'s child, in its To Do');
  assert.deepStrictEqual(found('demo-30-2'), ['DEMO-30'], 'a session\'s name');
  assert.deepStrictEqual(found('web#213'), ['DEMO-31'], 'a PR as repo#N');
  assert.deepStrictEqual(found('#213'), ['DEMO-31']);
  assert.deepStrictEqual(found('Release Notes'), ['s:free'], 'a session of no ticket by its conversation\'s title');
  assert.deepStrictEqual(found('web-3'), ['s:free'], 'and by its name');
  assert.deepStrictEqual(found('export fix'), ['AB-1'], 'every word, each anywhere in the card');
  assert.deepStrictEqual(found('grace'), [], 'not by its assignee');
  assert.deepStrictEqual(found('nothing like it'), []);
  assert.deepStrictEqual(found('example.atlassian.net/browse/ab-12'), ['AB-12'], 'a link without its scheme, as the server takes one');
  const widget = searchSections(secs, 'widget');
  assert.deepStrictEqual(widget.map(s => [s.key, s.count]), [['DEMO-1', 3]], 'the sections left with no card go; each counts its own');
  assert.deepStrictEqual(widget[0].lanes.get('verifying'), [], 'every lane is there, maybe empty');
  assert.strictEqual(secs.find(s => s.key === NO_EPIC).lanes.get('todo').length, 1, 'the sections given are left as they were');
  assert.strictEqual(searchSections(secs, '  '), secs, 'no query: the sections as they were');
  assert.deepStrictEqual(searchSections(null, 'export'), []);
});

test('finds a word shaped like a key whole where a card has it, and a key a title names', () => {
  const data = searchBoard();
  data.todo.issues.push({ key: 'AB-10', summary: 'Handle UTF-8 file names in uploads', type: 'Story', status: 'Open', category: 'new' });
  data.tickets.push(card('AB-50', 'research', [], { title: 'Follow up on AB-1' }));
  const secs = epicSections(data, lanesOf(data));
  const found = q => cardKeys(searchSections(secs, q));
  assert.deepStrictEqual(found('utf-8'), ['AB-10'], 'no card is UTF-8: the one whose title has it');
  assert.deepStrictEqual(found('UTF-8 file'), ['AB-10'], 'among other words');
  assert.deepStrictEqual(found('utf-80'), [], 'whole, not part of a longer word');
  assert.deepStrictEqual(found('ab-1'), ['AB-50', 'AB-1'], 'AB-1, and the card whose title names it, not AB-12 nor AB-123');
  assert.deepStrictEqual(found('ab-50'), ['AB-50']);
});

test('searches an epic of yours by its key or its summary, keeping its section whole', () => {
  const data = searchBoard();
  data.todo.issues.push({ key: 'DEMO-2', summary: 'Exports to come', type: 'Epic', status: 'To Do', category: 'new' });
  const secs = epicSections(data, lanesOf(data));
  const sections = q => searchSections(secs, q).map(s => [s.key, s.count]);
  assert.deepStrictEqual(sections('demo-1'), [['DEMO-1', 3]], 'its key: all its cards');
  assert.deepStrictEqual(sections('widgets'), [['DEMO-1', 3]], 'its summary, which no card of it has whole');
  assert.deepStrictEqual(cardKeys(searchSections(secs, 'widgets')), ['DEMO-33', 'DEMO-31', 'DEMO-30']);
  assert.deepStrictEqual(sections('exports to come'), [['DEMO-2', 0]], 'one with no card shows too, its head');
  assert.deepStrictEqual(sections('widget api'), [['DEMO-1', 1]], 'words its summary lacks: its cards that have them');
  assert.deepStrictEqual(sections(''), secs.map(s => [s.key, s.count]));
});

test('combines a search with the chips: a card shows when it passes both, a To Do card never', () => {
  const data = searchBoard(), secs = epicSections(data, lanesOf(data));
  const both = (q, states) => cardKeys(searchSections(filterSections(secs, states), q));
  assert.deepStrictEqual(both('widget', ['waiting']), ['DEMO-31', 'DEMO-30']);
  assert.deepStrictEqual(both('widget', ['turn', 'waiting']), ['DEMO-31', 'DEMO-30']);
  assert.deepStrictEqual(both('export', ['working']), ['AB-1'], 'To Do\'s AB-9 has the word but no session');
  assert.deepStrictEqual(both('AB-12', ['working']), []);
  assert.deepStrictEqual(both('', ['working']), ['s:free', 'AB-1'], 'no query: the chips alone');
});

test('tells a search for a key, and says what a search or a filter found nothing of', () => {
  for (const [q, key] of [['abc-12', 'ABC-12'], [' ABC-12 ', 'ABC-12'], ['https://example.atlassian.net/browse/abc-7', 'ABC-7'],
    ['https://example.atlassian.net/jira/software/projects/ABC/boards/1?selectedIssue=ABC-8', 'ABC-8'], ['ABC-12 fix', ''], ['nt-fix-login', ''],
    ['abc', ''], ['', ''], [null, ''], ['https://example.com/nothing', ''], ['example.atlassian.net/browse/abc-7', 'ABC-7'],
    ['example.atlassian.net/jira/software/projects/ABC/boards/1?selectedIssue=ABC-8', 'ABC-8'],
    ['https://example.atlassian.net/jira/software/c/projects/ABC/issues/ABC-99', 'ABC-99'], ['web/pull/213', ''], ['fix the/export', '']]) {
    assert.strictEqual(searchKey(q), key, String(q));
  }
  assert.strictEqual(noMatchText(' export ', []), 'No card matches “export”');
  assert.strictEqual(noMatchText('export', ['waiting']), 'No card matching “export” has a session waiting for you');
  assert.strictEqual(noMatchText('', new Set(['working', 'turn'])), 'No card has a session waiting for you or working', 'the chips alone');
  assert.strictEqual(shownTip('export', []), 'The cards matching “export”, of every card');
  assert.strictEqual(shownTip('', ['waiting']), 'The cards with a session waiting for you, of every card but To Do');
  assert.strictEqual(shownTip('export', ['waiting']), 'The cards matching “export” with a session waiting for you, of every card but To Do');
  assert.strictEqual(clearedNote('AB-1', 'export', []), 'Cleared the search to show AB-1');
  assert.strictEqual(clearedNote('AB-1', '', ['waiting']), 'Cleared the filter to show AB-1');
  assert.strictEqual(clearedNote('AB-1', 'export', new Set(['waiting'])), 'Cleared the search and the filter to show AB-1');
  assert.strictEqual(clearedNote('AB-1', ' ', []), '');
});

test('folds exactly the empty columns while a filter is on, Done and To Do too, whatever was folded by hand', () => {
  const data = board(), lanes = lanesOf(data), secs = epicSections(data, lanes);
  const folds = { implementing: true, parked: true };
  const open = cols => cols.filter(c => !c.folded).map(c => c.id);
  const shown = filterSections(secs, ['working']);
  assert.deepStrictEqual(open(boardColumns(shown, lanes, { folds, filtering: true })), ['implementing', 'verifying']);
  assert.deepStrictEqual(open(boardColumns(secs, lanes, { folds, open: ['done'] })), ['todo', 'research', 'verifying', 'awaiting-review', 'done'],
    'without a filter the folds made by hand hold, and Done stays open while it holds Show older');
  const cols = boardColumns(shown, lanes, { folds, filtering: true });
  assert.deepStrictEqual(sectionColumns(shown[1], cols).filter(c => !c.folded).map(c => `${c.id}:${c.items.length}`), ['implementing:1', 'verifying:1'],
    'a section shows the columns the filter left cards in, its own ones maybe empty');
});

test('words what a filter shows, for its chip and for a board with nothing to show', () => {
  assert.strictEqual(filterLabel(['waiting']), 'waiting for you');
  assert.strictEqual(filterLabel(new Set(['working', 'turn'])), 'waiting for you or working', 'in the chips\' order');
  assert.strictEqual(filterLabel(['working', 'waiting', 'turn']), 'waiting for you or working', 'your turn is one of what waits for you');
  assert.strictEqual(filterLabel([]), '');
  assert.strictEqual(filterTip('waiting', { cards: 2, sessions: 3 }), '2 cards · 3 sessions waiting for you\nShow only these cards');
  assert.strictEqual(filterTip('working', { cards: 1, sessions: 1 }), '1 card working\nShow only these cards', 'sessions only when they are more');
  assert.strictEqual(filterTip('waiting', { cards: 1, sessions: 1, pressed: true }), '1 card waiting for you\nClick again to show every card');
  assert.strictEqual(filterTip('waiting', { cards: 0, sessions: 2 }), 'No card has a session waiting for you');
  assert.strictEqual(filterTip('waiting', { pressed: true }), '0 cards waiting for you\nClick again to show every card');
});

test('takes the day before while the clock is short of the day\'s start', () => {
  const at = (...parts) => new Date(...parts).getTime();
  assert.strictEqual(dayKey(at(2026, 9, 19, 7, 59)), '2026-10-18', 'days start at 08:00');
  assert.strictEqual(dayKey(at(2026, 9, 19, 8, 0)), '2026-10-19');
  assert.strictEqual(dayKey(at(2026, 9, 19, 3, 59), '04:00'), '2026-10-18');
  assert.strictEqual(dayKey(at(2026, 9, 19, 4, 0), '04:00'), '2026-10-19');
  assert.strictEqual(dayKey(new Date(2026, 9, 19, 0, 0), '00:00'), '2026-10-19', 'a Date, a day starting at midnight');
  assert.strictEqual(dayKey(at(2026, 10, 1, 6, 30)), '2026-10-31', 'across a month');
  assert.strictEqual(dayKey(at(2027, 0, 1, 0, 30), '04:00'), '2026-12-31', 'across a year');
  assert.strictEqual(dayKey(at(2026, 2, 8, 7, 0)), '2026-03-07', 'on the day the clocks go forward');
  assert.strictEqual(dayKey(at(2026, 9, 19, 7, 0), 'soon'), '2026-10-18', 'a start that is no time is 08:00');
  assert.strictEqual(dayKey(at(2026, 9, 19, 7, 0), '7:30'), '2026-10-18');
});

test('opens on Today the first time a day, else on the view shown last', () => {
  const today = '2026-10-19';
  assert.deepStrictEqual(initialView({ stored: { view: 'board', day: '2026-10-18' }, todayFirst: true, today }), { view: 'today', day: today }, 'a new day');
  assert.deepStrictEqual(initialView({ stored: { view: 'board', day: today }, today }), { view: 'board', day: today }, 'the same day');
  assert.deepStrictEqual(initialView({ stored: { view: 'queue', day: today }, today }), { view: 'queue', day: today }, 'the Queue shown last');
  withProfile(PROFILE_OFF, () => assert.deepStrictEqual(initialView({ stored: { view: 'queue', day: today }, today }), { view: 'board', day: today }, 'no Queue without a dev env'));
  assert.deepStrictEqual(initialView({ stored: { view: 'reviews', day: today }, today }), { view: 'board', day: today }, 'the Reviews tab shown last is the Board now');
  assert.deepStrictEqual(initialView({ stored: { view: 'today', day: today }, todayFirst: false, today }), { view: 'today', day: today });
  assert.deepStrictEqual(initialView({ stored: { view: 'board', day: '2026-10-18' }, todayFirst: false, today }), { view: 'board', day: today },
    'Start each day on Home unchecked');
  assert.deepStrictEqual(initialView({ stored: null, today }), { view: 'today', day: today }, 'never shown');
  assert.deepStrictEqual(initialView({ stored: null, todayFirst: false, today }), { view: 'board', day: today });
  assert.deepStrictEqual(initialView({ stored: { view: 'graph', day: today }, today }), { view: 'board', day: today }, 'a view there is not');
  assert.deepStrictEqual(initialView({ stored: 'today', today }), { view: 'today', day: today }, 'what the store should not hold is a new day');
  assert.deepStrictEqual(initialView({ stored: { view: 'board', day: '2026-10-18' }, todayFirst: undefined, today }).view, 'today');
});

const { stages, stageSections, stageCounts, laneOf, ticketLane, dropRule: stageDropRule, stagingFollows } = require('../web/dashutil.js');

const stageSecs = () => [
  { key: 'E-1', count: 6, lanes: new Map([['todo', [{ key: 'J-1' }]], ['research', [{ key: 'A-1' }]], ['implementing', [{ key: 'A-2' }]], ['in-review', [{ key: 'A-3' }]],
    ['merged', [{ key: 'A-4' }]], ['staging', [{ key: 'A-5' }]], ['done', [{ key: 'A-6' }]]]) },
  { key: 'E-2', count: 1, lanes: new Map([['verifying', [{ key: 'BC-1' }]]]) },
];
const keysIn = secs => secs.map(s => `${s.key}:${[...s.lanes.values()].flat().map(i => i.key).join(',')}`);

test('names the stage chips as the Jira board names its stages, In Progress spanning the four working lanes', () => {
  assert.deepStrictEqual(stages().map(s => s.name), ['In Progress', 'In Review', 'Ready to Ship', 'Released']);
  assert.deepStrictEqual(stages().map(s => s.short), ['Progress', 'Review', 'Ship', 'Released']);
  assert.deepStrictEqual(stages()[0].lanes, ['research', 'implementing', 'verifying', 'awaiting-review']);
});

test('shows no stage chips with Jira off, and nothing of a stage there is not', () => {
  withProfile(PROFILE_OFF, () => {
    assert.deepStrictEqual(stages(), []);
    assert.deepStrictEqual(stageCounts(stageSecs()), {});
    assert.deepStrictEqual(keysIn(stageSections(stageSecs(), 'review')), keysIn(stageSecs()), 'a stage there is not filters nothing');
  });
});

test('counts the cards of each stage, of every section', () => {
  assert.deepStrictEqual(stageCounts(stageSecs()), { progress: 3, review: 1, deploy: 1, staging: 1 });
  assert.deepStrictEqual(stageCounts([]), { progress: 0, review: 0, deploy: 0, staging: 0 });
});

test('shows only the cards of a stage pressed, the sections with none of them gone', () => {
  assert.deepStrictEqual(keysIn(stageSections(stageSecs(), 'progress')), ['E-1:A-1,A-2', 'E-2:BC-1']);
  assert.deepStrictEqual(keysIn(stageSections(stageSecs(), 'review')), ['E-1:A-3']);
  assert.deepStrictEqual(keysIn(stageSections(stageSecs(), 'staging')), ['E-1:A-5']);
  assert.strictEqual(stageSections(stageSecs(), 'review')[0].count, 1);
  assert.deepStrictEqual(keysIn(stageSections(stageSecs(), '')), keysIn(stageSecs()), 'no stage, every card');
  assert.deepStrictEqual(keysIn(searchSections(stageSections(stageSecs(), 'progress'), 'BC-1')), ['E-2:BC-1'], 'with the search');
  assert.strictEqual(noMatchText('', [], 'staging'), 'No card is in Released');
  assert.strictEqual(noMatchText('zz', [], 'review'), 'No card in In Review matches “zz”');
  assert.strictEqual(shownTip('', [], 'deploy'), 'The cards in Ready to Ship, of every card');
});

test('puts a merged ticket in Released once Jira has it there, the others where they were', () => {
  assert.strictEqual(laneOf('merged', 'Released'), 'staging');
  assert.strictEqual(laneOf('merged', 'released '), 'staging');
  assert.strictEqual(laneOf('merged', 'Ready to Ship'), 'merged');
  assert.strictEqual(laneOf('merged'), 'merged');
  assert.strictEqual(laneOf('done', 'Released'), 'done');
  assert.strictEqual(laneOf('in-review', 'Released'), 'in-review');
  assert.strictEqual(ticketLane({ status: 'merged', jira: { status: 'Released' } }), 'staging');
  assert.strictEqual(ticketLane({ status: 'merged', jira: null }), 'merged');
  const lanes = boardLanes({ tickets: [
    { key: 'A-1', status: 'merged', completed: '2026-03-01', jira: { status: 'Released' } },
    { key: 'A-2', status: 'merged', completed: '2026-03-01', jira: { status: 'Ready to Ship' } },
    { key: 'A-3', status: 'done', completed: '2026-03-01', jira: { status: 'Done' } },
  ] }, { now: Date.parse('2026-03-02T12:00:00Z') });
  const of = id => lanes.find(l => l.id === id).items.map(t => t.key);
  assert.deepStrictEqual([of('merged'), of('staging'), of('done')], [['A-2'], ['A-1'], ['A-3']]);
  assert.deepStrictEqual(lanes.map(l => l.id).slice(-4), ['merged', 'staging', 'done', 'parked']);
});

test('refuses every drop on Released, which follows Jira, and moves a card in it as one in Ready to Ship', () => {
  const follows = stagingFollows();
  assert.strictEqual(follows, 'Released follows Jira: a refresh moves a merged ticket here once Jira says so');
  const merged = { kind: 'ticket', key: 'A-1', status: 'merged', lane: 'merged' };
  assert.deepStrictEqual(stageDropRule(merged, 'staging'), { act: 'status', refuse: follows, label: 'Follows Jira' });
  assert.deepStrictEqual(stageDropRule({ kind: 'ticket', key: 'A-2', status: 'in-review', lane: 'in-review' }, 'staging'), { act: 'status', refuse: follows, label: 'Follows Jira' });
  assert.deepStrictEqual(stageDropRule({ kind: 'todo', key: 'J-1', lane: 'todo', mine: true }, 'staging'), { act: 'status', refuse: follows, label: 'Follows Jira' });
  const staged = { ...merged, lane: 'staging' };
  for (const lane of ['todo', 'research', 'implementing', 'verifying', 'awaiting-review', 'in-review', 'done', 'parked']) {
    assert.deepStrictEqual(stageDropRule(staged, lane), stageDropRule(merged, lane), lane);
  }
  assert.strictEqual(stageDropRule(staged, 'merged'), null, 'merged already');
  assert.strictEqual(stageDropRule(staged, 'staging'), null);
});

test('reads a card\'s states from the inventory, as Home and Needs you count them', () => {
  const ask = (kind, state = 'open') => ({ kind, state });
  assert.deepStrictEqual(inventoryStates(null, [ask('turn')]), null, 'no inventory item: the card\'s sessions count');
  assert.deepStrictEqual(inventoryStates({ state: 'work' }, []), ['working']);
  assert.deepStrictEqual(inventoryStates({ state: 'you' }, [ask('turn'), ask('decision'), ask('gate')]), ['waiting'], 'one need however many asks, of any kind');
  assert.deepStrictEqual(inventoryStates({ state: 'work', step: { actor: 'you', word: 'Review' } }, []), ['waiting', 'working'], 'the step says it needs you, with no ask');
  assert.deepStrictEqual(inventoryStates({ state: '', step: { actor: 'agent', word: 'Working' } }, []), []);
  const items = [{ state: 'work' }, { state: 'work', hidden: true }, { state: 'you' }, { state: 'idle' }];
  const asks = [ask('turn'), ask('decision'), ask('question'), ask('turn', 'answered')];
  assert.deepStrictEqual(inventoryCounts(asks, items), { waiting: 2, turn: 1, working: 1 });
  const needs = asks.filter(a => a.state === 'open').length, n = inventoryCounts(asks, items);
  assert.strictEqual(n.waiting + n.turn, needs, 'waiting + your turn is the Needs you count');
});

test('filters and counts the cards by a states function when given one', () => {
  const data = board(), secs = epicSections(data, lanesOf(data));
  const none = () => [], all = () => ['working'];
  assert.deepStrictEqual(filterCounts(secs, none), { waiting: 0, stopped: 0, working: 0, total: 8 });
  assert.strictEqual(filterCounts(secs, all).working, 8);
  assert.deepStrictEqual(filterSections(secs, ['waiting'], none), []);
});

test('the drawer says the next step as every surface does, the ledger\'s line under it as the agent\'s note', () => {
  const { drawerNext } = require('../web/dashutil.js');
  const step = { word: 'Review', actor: 'you', next: 'Review what round 3 changed.' };
  assert.deepStrictEqual(drawerNext(step, 'address review round 37'), [{ label: 'Next', text: 'Review what round 3 changed.' }, { label: "Agent's note", text: 'address review round 37' }]);
  assert.deepStrictEqual(drawerNext(step, 'review what round 3 changed'), [{ label: 'Next', text: 'Review what round 3 changed.' }], 'the same words once');
  assert.deepStrictEqual(drawerNext(null, 'open the PRs'), [{ label: 'Next', text: 'open the PRs' }], 'no workspace: the ledger is all there is');
  assert.deepStrictEqual(drawerNext({ next: '' }, ''), []);
});
