// Tests for web/dashutil.js's helpers of the board's epics: its sections, one per epic assigned to you,
// and their columns, the sessions of no ticket in the section of no epic by their marks, the parent
// pill of a card, an epic child's avatar and the epic drawer's children, and of what starting an issue
// does in Jira, as the start dialog and its toast say it. Run with: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const {
  boardLanes, drawerTabs, NO_EPIC, tint, epicKeys, epicOf, sectionOf, parentPill, yourEpics, epicSections, sectionFolded, toggleSection, capLane, columnFolded, boardColumns, sectionColumns, colTemplate, colsWidth, colsMin, COL_MIN, STRIP_W, LANE_GAP, colWidth, colPrefs, cellKey, epicProgress,
  dropRule, foldKey, foldsOf, assigneeChip, initials, assigneeBadge, startNote, jiraPlan, jiraDone, startFailure, epicChildren,
} = require('../web/dashutil.js');
const wbprofile = require('../web/profile.js');
const PROFILE = require('./fixtures/profile.json');
// The profile the helpers read: the example's, everything on; withProfile runs fn under another.
wbprofile.set(PROFILE);
test.after(() => wbprofile.reset());
const withProfile = (p, fn) => { wbprofile.set(p); try { return fn(); } finally { wbprofile.set(PROFILE); } };

const NOW = Date.parse('2026-10-16T12:00:00Z');
const widgets = { key: 'DEMO-1', summary: 'Widgets', type: 'Epic', epic: null };
const widgetUI = { key: 'DEMO-32', summary: 'Widget UI', type: 'Story', epic: { key: 'DEMO-1', summary: 'Widgets' } };
const reports = { key: 'DEMO-9', summary: 'Legacy reports', type: 'Feature', epic: null }; // an epic type of another name
const card = (key, status, extra = {}) => ({ key, status, started: '2026-10-01', sessions: [], ...extra });
const issue = (key, extra = {}) => ({ key, summary: 'Do ' + key, status: 'Open', category: 'new', type: 'Story', ...extra });
const child = (key, assignee, onBoard = false) => ({ key, summary: 'Do ' + key, status: 'To Do', category: 'new', type: 'Story', assignee, onBoard, parent: widgets });
const fetched = '2026-10-15T12:00:00Z';

// A board with two epics assigned to you, so among your issues of the To Do lane: one at work (DEMO-1:
// a story and a sub-task of its story) and one To Do in Jira (DEMO-2); two that are not yours, one by
// a type of another name (DEMO-9) and that of a finished ticket (DEMO-5); and the cards of no epic.
const board = () => ({
  sessions: [{ id: 'free', state: 'idle', agent: 'shell' }],
  tickets: [
    card('DEMO-30', 'implementing', { parent: widgets }),
    card('DEMO-31', 'research', { parent: widgetUI }),
    card('DEMO-40', 'in-review', { parent: reports }),
    card('DEMO-60', 'done', { completed: '2026-10-15', parent: { key: 'DEMO-5', summary: 'Old work', type: 'Epic', epic: null } }),
    card('T-1', 'parked'),
  ],
  todo: { ok: true, issues: [issue('DEMO-1', { type: 'Epic', summary: 'Widgets', status: 'In Progress', category: 'indeterminate', parent: null }), issue('DEMO-11', { parent: widgets }), issue('DEMO-13', { type: 'Subtask', parent: widgetUI }),
    issue('DEMO-2', { type: 'Epic', summary: 'Exports', parent: null }), issue('DEMO-12', { type: 'Bug', parent: null })] },
  epics: [
    { key: 'DEMO-1', summary: 'Widgets', status: 'In Progress', category: 'indeterminate', url: 'https://example.atlassian.net/browse/DEMO-1', total: 6, done: 2, fetched,
      children: [child('DEMO-30', 'Ada Example', true), child('DEMO-11', 'Ada Example'), child('DEMO-32', ''), child('DEMO-33', 'Grace Example')] },
    { key: 'DEMO-2', summary: 'Exports', status: 'To Do', category: 'new', total: 1, done: 0, fetched, children: [{ ...child('DEMO-50', ''), parent: null }] },
    { key: 'DEMO-5', summary: 'Old work', status: 'Done', category: 'done', total: 3, done: 3, fetched, children: [] },
    { key: 'DEMO-9', summary: 'Legacy reports', status: 'In Progress', category: 'indeterminate', total: 0, done: 0, fetched: '', children: [] },
  ],
});

const sectionsOf = data => epicSections(data, boardLanes(data, { now: NOW }));
// keysOf is a section's cards by lane, the lanes with none left out, a session of no ticket as s:<id>.
const keysOf = sec => Object.fromEntries([...sec.lanes].filter(([, items]) => items.length).map(([id, items]) => [id, items.map(i => (i.session ? 's:' + i.session.id : i.key || i.id))]));

test('gives each epic assigned to you a section, then the section of no epic, which holds every other card', () => {
  const data = board();
  assert.deepStrictEqual([...yourEpics(data)], [['DEMO-1', 'Widgets'], ['DEMO-2', 'Exports']], 'yours: the To Do issues that are epics');
  assert.deepStrictEqual([...yourEpics({ tickets: [card('X-1', 'implementing', { type: 'Epic', title: 'Ex' })] })], [['X-1', 'Ex']], 'and the tickets that are');
  const secs = sectionsOf(data);
  assert.deepStrictEqual(secs.map(s => s.key), ['DEMO-1', NO_EPIC, 'DEMO-2'], 'what is in flight first: an epic with a backlog only goes last');
  const [w, none, e] = secs;
  assert.deepStrictEqual(keysOf(w), { todo: ['DEMO-11', 'DEMO-13', 'DEMO-32', 'DEMO-33'], research: ['DEMO-31'], implementing: ['DEMO-30'] },
    'a sub-task goes with its story\'s epic; the open children not on the board follow the To Do issues; the epic heads its section, no card in it');
  assert.deepStrictEqual(keysOf(e), { todo: ['DEMO-50'] }, 'a To Do epic\'s section lists its children');
  assert.deepStrictEqual(keysOf(none), { todo: ['DEMO-12'], implementing: ['s:free'], 'in-review': ['DEMO-40'], done: ['DEMO-60'], parked: ['T-1'] },
    'the cards of the epics not yours go with those of no epic, the sessions of no ticket first in its Implementing');
  assert.ok(secs.every(s => !s.lanes.has('sessions')), 'no section has a Sessions lane');
  assert.deepStrictEqual([w.summary, w.status, w.category, w.url, w.count, w.active], ['Widgets', 'In Progress', 'indeterminate', 'https://example.atlassian.net/browse/DEMO-1', 6, true]);
  assert.deepStrictEqual(secs.map(s => s.count), [6, 5, 1], 'each section counts its own cards');
  // the open children of an epic not yours are listed nowhere
  data.epics.find(x => x.key === 'DEMO-9').children = [{ ...child('DEMO-41', 'Grace Example'), parent: reports }];
  assert.ok(!sectionsOf(data).some(s => [...s.lanes.values()].flat().some(i => i.key === 'DEMO-41')));
});

test('puts the sessions of no ticket in Implementing, Parked or nowhere by their marks, in Done while Show dismissed is on', () => {
  const data = board(), at = '2026-10-16T11:00:00Z', quiet = '2026-10-16T10:00:00Z';
  data.sessions = [
    { id: 'free', state: 'idle', agent: 'shell', lastActive: quiet },
    { id: 'parked', state: 'idle', agent: 'shell', lastActive: quiet },
    { id: 'gone', state: 'exited', agent: 'claude', since: quiet, lastActive: quiet },
    { id: 'back', state: 'working', agent: 'claude', lastActive: '2026-10-16T11:30:00Z' },
    { id: 'mine', state: 'idle', agent: 'shell', ticket: 'DEMO-30' },
  ];
  data.sessionBoard = { parked: { state: 'parked', at }, gone: { state: 'dismissed', at }, back: { state: 'parked', at }, mine: { state: 'parked', at } };
  const lanes = boardLanes(data, { now: NOW }), none = secs => secs.find(s => s.key === NO_EPIC);
  const n = none(epicSections(data, lanes));
  assert.deepStrictEqual(keysOf(n), { todo: ['DEMO-12'], implementing: ['s:back', 's:free'], 'in-review': ['DEMO-40'], done: ['DEMO-60'], parked: ['s:parked', 'T-1'] },
    'parked in Parked, first; dismissed nowhere; back in Implementing once active since; a session of a ticket on the board is its card\'s');
  assert.deepStrictEqual([n.count, n.dismissed], [7, 1], 'a dismissed session is no card, but counted');
  assert.deepStrictEqual([...n.lanes.values()].flat().filter(i => i.session).map(i => i.place), ['implementing', 'implementing', 'parked']);
  const shown = none(epicSections(data, lanes, { showDismissed: true }));
  assert.deepStrictEqual(keysOf(shown).done, ['s:gone', 'DEMO-60'], 'Show dismissed lists it first in Done');
  assert.deepStrictEqual([shown.count, shown.dismissed, shown.lanes.get('done')[0].place], [8, 1, 'hidden']);
  // the marks of this page's changes on their way stand in for the server's
  const pending = keysOf(none(epicSections(data, lanes, { marks: { free: { state: 'parked' } } })));
  assert.deepStrictEqual([pending.implementing, pending.parked], [['s:back', 's:parked', 's:gone'], ['s:free', 'T-1']]);
  assert.deepStrictEqual(keysOf(none(epicSections(data, lanes, { marks: null }))).implementing, ['s:back', 's:free', 's:parked', 's:gone'], 'a server keeping no marks');
  assert.ok(epicSections(data, lanes).filter(s => s.key !== NO_EPIC).every(s => s.dismissed === 0));
  // a session card moves between the columns of the lane of no epic: Parked parks it, Research takes none
  const card = { kind: 'session', key: 'free', status: '', lane: 'implementing', section: NO_EPIC };
  assert.deepStrictEqual(dropRule(card, 'parked'), { act: 'park' });
  assert.strictEqual(dropRule(card, 'research'), null);
});

test('lists the todo items in their section\'s To Do after its To Do issues, a no-ticket item\'s in the section of no epic', () => {
  const { filterSections, filterCounts } = require('../web/dashutil.js');
  const data = board();
  data.tickets.push(card('nt-later', 'todo', { noTicket: true, started: '2026-10-10' }), card('nt-soon', 'todo', { noTicket: true, started: '2026-10-12' }),
    card('DEMO-34', 'todo', { parent: widgets, started: '2026-10-11' }), card('DEMO-51', 'todo', { parent: { key: 'DEMO-2', summary: 'Exports', type: 'Epic' } }));
  const secs = sectionsOf(data), [w, none, e] = secs;
  assert.deepStrictEqual(keysOf(none).todo, ['DEMO-12', 'nt-soon', 'nt-later'], 'after the Jira issues, newest first');
  assert.deepStrictEqual(keysOf(w).todo, ['DEMO-11', 'DEMO-13', 'DEMO-34', 'DEMO-32', 'DEMO-33'], 'a Jira ticket set to todo goes with its epic, before the children not on the board');
  assert.deepStrictEqual([e.key, keysOf(e).todo, e.active], ['DEMO-2', ['DEMO-51', 'DEMO-50'], false], 'To Do is no work in progress');
  assert.deepStrictEqual(secs.map(s => s.count), [7, 7, 2]);
  assert.deepStrictEqual(keysOf(filterSections(secs, ['working']).find(s => s.key === NO_EPIC) || { lanes: new Map() }), {}, 'a filter shows no To Do card');
  assert.strictEqual(filterCounts(secs).total, filterCounts(sectionsOf(board())).total, 'nor counts one');
  // a lone item keeps Open unfolded where Jira has no issues for it
  const lone = { tickets: [card('nt-later', 'todo', { noTicket: true })], todo: { ok: true, issues: [] }, epics: [] }, loneLanes = boardLanes(lone, { now: NOW });
  assert.ok(!boardColumns(epicSections(lone, loneLanes), loneLanes).find(c => c.id === 'todo').folded);
  // a todo item moves to Research and no further; a ticket returns to To Do
  const nt = { kind: 'ticket', key: 'nt-soon', status: 'todo', lane: 'todo', noTicket: true, live: false, openPRs: 0, section: NO_EPIC };
  assert.deepStrictEqual(dropRule(nt, 'research'), { act: 'status', status: 'research' });
  assert.strictEqual(dropRule(nt, 'verifying'), null);
  const ticket = { kind: 'ticket', key: 'DEMO-30', status: 'implementing', lane: 'implementing', noTicket: false, live: false, openPRs: 0, section: 'DEMO-1' };
  assert.deepStrictEqual(dropRule(ticket, 'todo'), { act: 'todo' });
});

test('puts the sections with work in progress first, then those with cards past the backlog, then the backlogs, the section of no epic last of its kind', () => {
  const data = board();
  data.todo.issues.push(issue('DEMO-10', { type: 'Epic', summary: 'Ten', parent: null }), issue('DEMO-3', { type: 'Epic', summary: 'Three', parent: null }));
  data.tickets.push(card('DEMO-70', 'verifying', { parent: { key: 'DEMO-10', summary: 'Ten', type: 'Epic' } }), card('DEMO-71', 'parked', { parent: { key: 'DEMO-3', type: 'Epic' } }));
  assert.deepStrictEqual(sectionsOf(data).map(s => s.key), ['DEMO-1', 'DEMO-10', NO_EPIC, 'DEMO-3', 'DEMO-2']);
  assert.deepStrictEqual(sectionsOf(data).map(s => [s.active, s.live]), [[true, true], [true, true], [true, true], [false, true], [false, false]]);
  assert.strictEqual(sectionsOf(data).find(s => s.key === 'DEMO-3').summary, 'Three', 'an epic the server does not list takes its To Do issue\'s summary');
  // a move takes the card, and its section's place, along at once
  const moved = epicSections(data, boardLanes(data, { now: NOW, moves: new Map([['DEMO-71', 'implementing']]) }));
  assert.deepStrictEqual(moved.map(s => s.key), ['DEMO-1', 'DEMO-3', 'DEMO-10', NO_EPIC, 'DEMO-2']);
});

test('keeps the section of no epic, and nothing else, for a board without epics', () => {
  const secs = sectionsOf({ tickets: [card('A-1', 'research')], todo: null, epics: null });
  assert.deepStrictEqual(secs.map(s => s.key), [NO_EPIC]);
  assert.deepStrictEqual(keysOf(secs[0]), { research: ['A-1'] });
  assert.deepStrictEqual(sectionsOf({}).map(s => [s.key, s.count]), [[NO_EPIC, 0]]);
  // an epic not yours has no section, and yours has one with nothing in it too
  assert.ok(!sectionsOf(board()).some(s => s.key === 'DEMO-5' || s.key === 'DEMO-9'));
  const lone = { tickets: [], todo: { ok: true, issues: [issue('DEMO-2', { type: 'Epic', summary: 'Exports', parent: null })] }, epics: [] };
  assert.deepStrictEqual(sectionsOf(lone).map(s => [s.key, s.summary, s.count]), [['DEMO-2', 'Exports', 0], [NO_EPIC, '', 0]]);
});

test('gives every lane the same columns, folded alike, so that they line up', () => {
  const data = board(), lanes = boardLanes(data, { now: NOW }), secs = epicSections(data, lanes);
  const [w, none, e] = secs, cols = boardColumns(secs, lanes);
  const of = sec => sectionColumns(sec, cols).map(c => `${c.id}${c.folded ? '-' : ''}:${c.items.length}`).join(' ');
  assert.strictEqual(of(w), 'todo:4 research:1 implementing:1 verifying-:0 awaiting-review-:0 in-review:0 merged-:0 staging-:0 done:0 parked:0',
    'no Sessions; a column folds where no lane has a card in it');
  assert.strictEqual(of(e), 'todo:1 research:0 implementing:0 verifying-:0 awaiting-review-:0 in-review:0 merged-:0 staging-:0 done:0 parked:0');
  assert.strictEqual(of(none), 'todo:1 research:0 implementing:1 verifying-:0 awaiting-review-:0 in-review:1 merged-:0 staging-:0 done:1 parked:1');
  const shape = sec => sectionColumns(sec, cols).map(c => c.id + (c.folded ? '-' : '')).join(' ');
  assert.strictEqual(new Set(secs.map(shape)).size, 1, 'the same columns in every lane');
  assert.deepStrictEqual(cols.map(c => c.n), [6, 1, 2, 0, 0, 1, 0, 0, 1, 1], 'each column counts its cards across the lanes');
  assert.strictEqual(boardColumns(secs, lanes, { folds: { research: true, verifying: true } }).filter(c => c.folded).map(c => c.id).join(' '),
    'research verifying awaiting-review merged staging', 'a column folded by hand folds in every lane, cards or not');
  assert.strictEqual(boardColumns(secs, lanes, { folds: { verifying: false } }).find(c => c.id === 'verifying').folded, false, 'one unfolded by hand opens though empty in every lane');
  assert.deepStrictEqual(boardColumns(secs, lanes, { folds: { research: true } }).filter(c => c.id === 'research' || c.id === 'verifying').map(c => [c.id, c.folded, c.auto]),
    [['research', true, false], ['verifying', true, true]], 'auto is the board\'s own fold, by hand or not');
  // Open and Done fold empty as any column does; Done stays open while it holds Show older (open)
  for (const todo of [null, { ok: true, issues: [] }]) {
    const empty = { tickets: [card('A-1', 'research')], todo, epics: [] }, emptyLanes = boardLanes(empty, { now: NOW }), emptySecs = epicSections(empty, emptyLanes);
    assert.deepStrictEqual(boardColumns(emptySecs, emptyLanes).filter(c => !c.folded).map(c => c.id), ['research'], todo ? 'Jira has no issues for it' : 'its issues are loading');
    assert.deepStrictEqual(boardColumns(emptySecs, emptyLanes, { open: ['done'] }).filter(c => !c.folded).map(c => c.id), ['research', 'done']);
  }
  assert.deepStrictEqual(['todo', 'done', 'parked'].map(id => columnFolded(id, 0)), [true, true, true]);
  assert.deepStrictEqual([columnFolded('todo', 3, { todo: true }), columnFolded('done', 0, { done: false }), columnFolded('done', 0, {}, { open: ['done'] }), columnFolded('done', 0, { done: true }, { open: ['done'] })],
    [true, false, false, false], 'a fold by hand stands over the board\'s own, and what a column holds besides cards keeps it open');
  assert.deepStrictEqual([columnFolded('todo', 0, { todo: false }, { filtering: true }), columnFolded('todo', 2, { todo: true }, { filtering: true })], [true, false], 'a filter folds exactly the empty ones');
});

test('lays the columns out alike in every row: a strip for a folded one, the width set by hand, an equal share of the rest', () => {
  const cols = [{ id: 'todo', folded: false }, { id: 'research', folded: false }, { id: 'done', folded: true }, { id: 'parked', folded: true }];
  const K162 = 'calc(162px * var(--k, 1))', K36 = 'calc(36px * var(--k, 1))';
  assert.strictEqual(colTemplate(cols), `minmax(${K162}, 400px) minmax(${K162}, 400px) ${K36} ${K36}`, 'a share of 162px (at text 13, growing with --k) to 400px, so that a column alone never stretches across the board');
  assert.strictEqual(colTemplate(cols, { research: 300, done: 320 }), `minmax(${K162}, 400px) 300px ${K36} ${K36}`, 'a width by hand, a folded column a strip whatever its width');
  assert.strictEqual(colsWidth(cols), 162 * 2 + 36 * 2 + 3 * 8, 'the least the columns take: the board scrolls sideways under it');
  assert.strictEqual(colsWidth(cols, { todo: 190 }), 190 + 162 + 36 * 2 + 3 * 8);
  // Z8-13: at text 16 (--k 16/13) the open columns and strips grow, a width by hand stays
  assert.strictEqual(colsWidth(cols, { todo: 190 }, 16 / 13), 190 + (162 + 36 * 2) * 16 / 13 + 3 * 8);
  assert.strictEqual(colsMin(cols), `calc(24px + calc(${162 * 2 + 36 * 2}px * var(--k, 1)))`, 'as CSS, the scaled part by --k');
  assert.strictEqual(colsMin(cols, { todo: 190 }), `calc(${190 + 24}px + calc(${162 + 36 * 2}px * var(--k, 1)))`);
  assert.strictEqual(colsMin([]), '0px');
  assert.ok(6 * COL_MIN + 4 * STRIP_W + 9 * LANE_GAP <= 1198, 'six open columns and four strips fit a 1280px screen\'s board with no sideways scroll');
  assert.deepStrictEqual([colWidth(150), colWidth(250.4), colWidth(999), colWidth(0), colWidth('x'), colWidth(-5), colWidth(null)], [190, 250, 400, 0, 0, 0, 0], 'from 190px to 400px, none for what is no width');
  assert.strictEqual(colTemplate([]), '');
  assert.strictEqual(colsWidth([]), 0);
});

test('reads the columns\' folds and widths as the store keeps them, the folds of old by section dropped', () => {
  assert.deepStrictEqual(colPrefs(null, {}, ['parked', 'research', '~none/todo', 'DEMO-1/done']), { folds: { parked: true, research: true }, widths: {} }, 'before: a bare lane folded everywhere, a section\'s own fold dropped');
  assert.deepStrictEqual(colPrefs(null, undefined), { folds: { parked: true }, widths: {} }, 'Parked starts folded');
  assert.deepStrictEqual(colPrefs({ parked: false, todo: true, x: 'yes' }, { todo: 260, research: 1000, done: 'wide' }, ['research']), { folds: { parked: false, todo: true }, widths: { todo: 260, research: 400 } }, 'once kept, the old folds count for nothing; what is no fold or width is dropped');
  assert.deepStrictEqual(colPrefs([], {}), { folds: { parked: true }, widths: {} }, 'a list is no fold map: as if none were kept');
  assert.deepStrictEqual([cellKey('', 'todo'), cellKey('DEMO-1', 'todo')], ['~none|todo', 'DEMO-1|todo']);
});

test('lists an epic\'s open children in its To Do, theirs and unassigned ones too, with their assignee', () => {
  const [w] = sectionsOf(board());
  const todo = w.lanes.get('todo');
  assert.deepStrictEqual(todo.map(i => [i.key, i.assignee]), [['DEMO-11', 'Ada Example'], ['DEMO-13', undefined], ['DEMO-32', ''], ['DEMO-33', 'Grace Example']]);
  assert.strictEqual(todo[0].status, 'Open', 'a To Do issue that is a child keeps its own fields');
  assert.deepStrictEqual(todo.map(assigneeChip), [
    { text: 'Ada Example', tip: 'Assigned to Ada Example in Jira', none: false }, null,
    { text: 'Unassigned', tip: 'Unassigned in Jira', none: true }, { text: 'Grace Example', tip: 'Assigned to Grace Example in Jira', none: false },
  ]);
  // a child that reached the board is its card, not Open's, even before the server marks it
  const data = board();
  data.tickets.push(card('DEMO-33', 'research', { parent: widgets }));
  assert.deepStrictEqual(sectionsOf(data)[0].lanes.get('todo').map(i => i.key), ['DEMO-11', 'DEMO-13', 'DEMO-32']);
  assert.deepStrictEqual(keysOf(sectionsOf(data)[0]).research, ['DEMO-31', 'DEMO-33']);
});

test('shows the initials of someone else\'s issue on its card, and marks an unassigned one', () => {
  const [w] = sectionsOf(board());
  const mine = new Set(board().todo.issues.map(i => i.key));
  assert.deepStrictEqual(w.lanes.get('todo').map(i => assigneeBadge(i, mine.has(i.key))), [
    null, null, { text: '', tip: 'Unassigned in Jira', color: '', none: true },
    { text: 'GE', tip: 'Assigned to Grace Example in Jira', color: tint('Grace Example'), none: false },
  ], 'your To Do issues have none, a child of no assignee to tell neither');
  assert.deepStrictEqual(['Ada Example', 'grace', '  Ada B. Lovelace ', 'Ölaf Ünder', ''].map(initials), ['AE', 'G', 'AL', 'ÖÜ', '']);
  assert.strictEqual(assigneeBadge({ key: 'X-1', assignee: 'Ada Example' }).color, tint('Ada Example'), 'a name keeps its tint');
});

test('counts an epic\'s progress once its children were fetched', () => {
  assert.deepStrictEqual(epicProgress({ total: 6, done: 2, fetched }), { done: 2, total: 6, pct: 33, text: '2/6', tip: '2 of 6 children done' });
  assert.deepStrictEqual(epicProgress({ total: 3, done: 3, fetched }), { done: 3, total: 3, pct: 100, text: '3/3', tip: '3 of 3 children done' });
  assert.deepStrictEqual(epicProgress({ total: 0, done: 0, fetched }), { done: 0, total: 0, pct: 0, text: '0/0', tip: 'No children' });
  assert.deepStrictEqual(epicProgress({ total: 2, done: 5, fetched }).text, '2/2', 'done never passes the total');
  assert.strictEqual(epicProgress({ total: 6, done: 2, fetched: '' }), null);
  assert.strictEqual(epicProgress(null), null);
  const secs = sectionsOf(board());
  assert.deepStrictEqual(secs.map(s => (epicProgress(s) || {}).text || ''), ['2/6', '', '0/1']);
});

test('says what a drop on each column of its lane does to a card', () => {
  const ticket = { kind: 'ticket', key: 'DEMO-30', status: 'implementing', lane: 'implementing', section: 'DEMO-1' };
  assert.deepStrictEqual(dropRule(ticket, 'verifying'), { act: 'status', status: 'verifying' });
  assert.deepStrictEqual(dropRule(ticket, 'done'), { act: 'done' });
  assert.strictEqual(dropRule(ticket, 'implementing'), null, 'its own column');
  const todo = { kind: 'todo', key: 'DEMO-33', status: '', lane: 'todo', section: 'DEMO-1' };
  assert.deepStrictEqual(dropRule(todo, 'research'), { act: 'start', action: 'research' });
  assert.deepStrictEqual(dropRule(todo, 'implementing'), { act: 'start', action: 'start' });
  assert.strictEqual(dropRule(todo, 'merged'), null);
  assert.deepStrictEqual(dropRule({ ...todo, key: 'DEMO-11', mine: true, category: 'indeterminate' }, 'in-review'), { act: 'track', status: 'in-review' }, 'a To Do issue of yours in progress is tracked');
  assert.strictEqual(dropRule({ ...todo, category: '' }, 'awaiting-review'), null,
    'an epic\'s child that is no To Do issue of yours is no work of yours to track, whatever Jira has it in');
  assert.deepStrictEqual(dropRule({ kind: 'ticket', key: 'T-1', status: 'parked', lane: 'parked', section: NO_EPIC }, 'research'), { act: 'status', status: 'research' });
});

test('words a card\'s parent pill: its epic, in its epic\'s section a sub-task\'s story, in the tint of the epic', () => {
  const keys = epicKeys(board());
  assert.deepStrictEqual(parentPill(widgets, keys), { key: 'DEMO-1', text: 'Widgets', tip: 'Epic DEMO-1: Widgets', color: tint('DEMO-1'), epic: true });
  assert.deepStrictEqual(parentPill(widgetUI, keys), { key: 'DEMO-1', text: 'Widgets', tip: 'Epic DEMO-1: Widgets\nStory DEMO-32: Widget UI', color: tint('DEMO-1'), epic: true },
    'out of its epic\'s section a sub-task shows its story\'s epic, the story in the tooltip');
  assert.deepStrictEqual(parentPill(reports, keys).epic, true, 'an epic type of another name, known by the epics');
  assert.deepStrictEqual(parentPill(reports, new Set()), { key: 'DEMO-9', text: 'Legacy reports', tip: 'Feature DEMO-9: Legacy reports', color: '', epic: false },
    'not known as an epic, and of no epic');
  assert.deepStrictEqual(parentPill({ key: 'DEMO-7', type: 'Epic' }, keys), { key: 'DEMO-7', text: 'DEMO-7', tip: 'Epic DEMO-7', color: tint('DEMO-7'), epic: true });
  assert.deepStrictEqual(parentPill({ key: 'DEMO-8', summary: 'Loose', type: 'Task', epic: null }, keys), { key: 'DEMO-8', text: 'Loose', tip: 'Task DEMO-8: Loose', color: '', epic: false });
  for (const p of [null, undefined, {}, { summary: 'no key' }]) assert.strictEqual(parentPill(p, keys), null);
  // an epic's section is its epic: only a sub-task's story keeps its pill there
  assert.strictEqual(parentPill(widgets, keys, true), null);
  assert.deepStrictEqual(parentPill(widgetUI, keys, true), { key: 'DEMO-32', text: 'Widget UI', tip: 'Story DEMO-32: Widget UI\nEpic DEMO-1: Widgets', color: tint('DEMO-1'), epic: false },
    'a story takes its epic\'s tint');
  // a key keeps its tint, one of eight greys of the neutral ramp (the colour rule: an identity is no meaning)
  const tints = new Set(Array.from({ length: 40 }, (_, n) => tint(`DEMO-${n}`)));
  assert.ok(tints.size > 4 && tints.size <= 8 && [...tints].every(c => /^var\(--g-[0-9a-f]{2}\)$/.test(c)), [...tints].join(' '));
  assert.strictEqual(tint('PROJ-1029'), tint('PROJ-1029'));
});

test('finds the epic and the section of a ticket, To Do issue or child', () => {
  const keys = epicKeys(board());
  assert.deepStrictEqual(epicOf({ parent: widgets }, keys), { key: 'DEMO-1', summary: 'Widgets' });
  assert.deepStrictEqual(epicOf({ parent: widgetUI }, keys), { key: 'DEMO-1', summary: 'Widgets' }, 'a sub-task, by its story');
  assert.strictEqual(epicOf({ parent: { key: 'DEMO-8', type: 'Task', epic: null } }, keys), null, 'a sub-task of a story of no epic');
  assert.strictEqual(epicOf({ parent: null }, keys), null);
  assert.deepStrictEqual(sectionOf(card('DEMO-2', 'research', { title: 'Exports' }), keys), { key: 'DEMO-2', summary: 'Exports' }, 'a ticket that is an epic');
  assert.deepStrictEqual(sectionOf(card('T-1', 'parked'), keys), { key: NO_EPIC, summary: '' });
});

test('keeps the collapsed sections in the store, the section of no epic among them', () => {
  const m = new Map();
  const store = { get: (k, d) => (m.has(k) ? JSON.parse(m.get(k)) : d), set: (k, v) => m.set(k, JSON.stringify(v)) };
  const reload = () => foldsOf(store.get('board.collapsedEpics', []));
  assert.deepStrictEqual([...reload()], []);
  const toggle = key => store.set('board.collapsedEpics', toggleSection({ key, live: true }, reload(), []).folds);
  toggle('DEMO-9'); toggle(NO_EPIC); toggle('DEMO-1');
  assert.deepStrictEqual(m.get('board.collapsedEpics'), '["DEMO-1","DEMO-9","~none"]');
  toggle('DEMO-9');
  assert.deepStrictEqual([...reload()], ['DEMO-1', '~none']);
  m.set('board.collapsedEpics', '["DEMO-1", 7, null, "", {"x": 1}]');
  assert.deepStrictEqual([...reload()], ['DEMO-1'], 'what the store holds is checked');
  m.set('board.collapsedEpics', '"DEMO-1"');
  assert.deepStrictEqual([...reload()], []);
});

test('lists an epic\'s children for its drawer, with their tickets, then its other tickets', () => {
  const data = board();
  const rows = epicChildren(data, 'DEMO-1').map(c => [c.key, c.assignee, c.ticket ? c.ticket.status : null]);
  assert.deepStrictEqual(rows, [['DEMO-30', 'Ada Example', 'implementing'], ['DEMO-11', 'Ada Example', null], ['DEMO-32', '', null],
    ['DEMO-33', 'Grace Example', null], ['DEMO-31', undefined, 'research']]);
  assert.deepStrictEqual(epicChildren(data, 'DEMO-9').map(c => c.key), ['DEMO-40'], 'children not fetched: its tickets alone');
  assert.deepStrictEqual(epicChildren(data, 'NOPE-1'), []);
  assert.deepStrictEqual(drawerTabs(false, true).map(([id]) => id), ['children', 'details', 'handoff', 'plans', 'comments']);
  assert.deepStrictEqual(drawerTabs(true, true).map(([id]) => id), ['brief', 'handoff', 'plans'], 'a no-ticket item is never an epic');
});

test('says in the start dialog whose an issue is before moving it to In Progress, which makes it yours', () => {
  assert.deepStrictEqual(startNote({ assignee: 'Grace Example' }, false), { theirs: true, note: 'Assigned to Grace Example in Jira: moving it to In Progress assigns it to you' });
  assert.deepStrictEqual(startNote({ assignee: '' }, false), { theirs: false, note: 'unassigned in Jira' });
  assert.deepStrictEqual(startNote({ assignee: 'Ada Example' }, true), { theirs: false, note: '' }, 'one of your To Do issues');
  assert.deepStrictEqual(startNote({ status: 'Open' }, false), { theirs: false, note: '' }, 'no assignee known');
  assert.deepStrictEqual(startNote(null, false), { theirs: false, note: '' });
});

test('says what Move to In Progress does in Jira before the session starts, in the server\'s order', () => {
  assert.strictEqual(jiraPlan('Backlog', false),
    'before the session starts: assign it to you, move it onto the board if it is in the backlog, then Backlog → In Progress; the session starts only once these succeed');
  assert.strictEqual(jiraPlan('To Do', true),
    'before the session starts: assign it to you, set its team if it has none, move it onto the board if it is in the backlog, then To Do → In Progress; the session starts only once these succeed',
    'jira_team set');
  assert.strictEqual(jiraPlan('', false),
    'before the session starts: assign it to you, move it onto the board if it is in the backlog, then to In Progress if it is To Do; the session starts only once these succeed',
    'its status unknown');
});

test('words what the start did in Jira for its toast', () => {
  assert.strictEqual(jiraDone({ assigned: true, board: 'moved', transitioned: true, transition: 'In Progress', status: 'Open' }), 'assigned to you, moved onto the board, In Progress');
  assert.strictEqual(jiraDone({ assigned: true, team: '00000000', board: 'on the board', transitioned: true, transition: 'Start Progress' }), 'assigned to you, team set, Start Progress');
  assert.strictEqual(jiraDone({ assigned: true, board: 'on the board', transitioned: false, status: 'Selected' }), 'assigned to you', 'on the board, its first column past Open');
  assert.strictEqual(jiraDone({ assigned: false, transitioned: false, status: 'In Progress' }), 'In Progress already, left as it is', 'past Open in Jira by the start');
  assert.strictEqual(jiraDone({ assigned: false, transitioned: false }), '', 'without transition');
  assert.strictEqual(jiraDone(null), '', 'a server without the route');
});

test('says in the start dialog how to go on when a step in Jira failed', () => {
  const msg = 'assigned DEMO-11 to you, but could not move it onto its board: project DEMO has no board; the session was not started';
  assert.strictEqual(startFailure(msg, { assigned: true, failed: 'board', reason: 'project DEMO has no board', error: msg }),
    `${msg}. Start session tries again, skipping what is done; unchecked, Move to In Progress leaves Jira alone`);
  const theirs = 'could not assign DEMO-11 to you: it is assigned to Grace Example in Jira; the session was not started';
  assert.strictEqual(startFailure(theirs, { status: 'Open', assignee: 'Grace Example', failed: 'assign', reason: 'it is assigned to Grace Example in Jira' }),
    `${theirs}. Checked again, Move to In Progress takes it over from Grace Example; unchecked, it leaves Jira alone`, 'someone else\'s in Jira by the start');
  assert.strictEqual(startFailure('invalid effort "ultracode"', null), 'invalid effort "ultracode"', 'refused before Jira');
  assert.strictEqual(startFailure(' session DEMO-11-1 already exists ', { transitioned: false }), 'session DEMO-11-1 already exists', 'no step failed');
});

test('words the start\'s move in Jira by the workflow\'s start status', () => {
  withProfile({ ...PROFILE, jira: { ...PROFILE.jira, startStatus: 'Doing' } }, () => {
    assert.strictEqual(jiraPlan('To Do', false),
      'before the session starts: assign it to you, move it onto the board if it is in the backlog, then To Do → Doing; the session starts only once these succeed');
    assert.strictEqual(jiraPlan('', false), 'before the session starts: assign it to you, move it onto the board if it is in the backlog, then to Doing if it is To Do; the session starts only once these succeed');
    assert.strictEqual(startNote({ assignee: 'Grace Example' }, false).note, 'Assigned to Grace Example in Jira: moving it to Doing assigns it to you');
    assert.strictEqual(jiraDone({ assigned: true, transitioned: true }), 'assigned to you, Doing');
    assert.match(startFailure('could not assign DEMO-11', { failed: true, assignee: 'Grace Example' }), /Checked again, Move to Doing takes it over from Grace Example/);
  });
});

test('folds a section that holds a backlog only to its head, until it is opened by hand', () => {
  const secs = sectionsOf(board()), w = secs.find(s => s.key === 'DEMO-1'), e = secs.find(s => s.key === 'DEMO-2');
  const none = new Set();
  assert.deepStrictEqual([sectionFolded(w, none, none), sectionFolded(e, none, none)], [false, true], 'in flight shows, a backlog folds');
  assert.deepStrictEqual(toggleSection(e, [], []), { folds: [], opened: ['DEMO-2'] }, 'opening a backlog remembers it opened');
  assert.strictEqual(sectionFolded(e, none, new Set(['DEMO-2'])), false);
  assert.deepStrictEqual(toggleSection(e, [], ['DEMO-2']), { folds: [], opened: [] }, 'and folding it again forgets');
  assert.deepStrictEqual(toggleSection(w, [], []), { folds: ['DEMO-1'], opened: [] }, 'a section in flight folds by hand');
  assert.deepStrictEqual(toggleSection(w, ['DEMO-1'], []), { folds: [], opened: [] });
  assert.deepStrictEqual(toggleSection(e, ['DEMO-2'], []), { folds: [], opened: ['DEMO-2'] }, 'a fold kept from before it went quiet opens too');
});

test('caps a long lane at its first cards, unless one more would show them all', () => {
  const six = [1, 2, 3, 4, 5, 6], eleven = [...six, 7, 8, 9, 10, 11];
  assert.deepStrictEqual(capLane(eleven, 5), { items: [1, 2, 3, 4, 5], more: 6 });
  assert.deepStrictEqual(capLane(six, 5), { items: six, more: 0 }, 'no "Show 1 more" in place of the card itself');
  assert.deepStrictEqual(capLane(eleven, 5, true), { items: eleven, more: 0 }, 'open');
  assert.deepStrictEqual(capLane(null, 5), { items: [], more: 0 });
});
