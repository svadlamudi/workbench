// Tests for web/overviewutil.js, the cards and sections of the workspace overview's Grid and Tree.
const test = require('node:test');
const assert = require('node:assert');
const u = require('../web/overviewutil.js');
const g = require('../web/wsgrouputil.js');

const NOW = Date.parse('2026-11-16T12:00:00Z');
const at = mins => new Date(NOW - mins * 60000).toISOString();

const projects = [
  { id: 'p1', name: 'PROJ-1', path: '/s/PROJ-1' },
  { id: 'p2', name: 'nt-tidy-docs', path: '/s/nt-tidy-docs' },
  { id: 'p3', name: 'gadget', path: '/src/gadget' },
  { id: 'p4', name: 'G1', path: '/s/PROJ-1-stack/G1', stack: { key: 'PROJ-1', parent: '/s/PROJ-1', group: 'G1' } },
  { id: 'p5', name: 'task', path: '/s/task' },
  { id: 'p6', name: 'pr', path: '/s/pr-9' },
];
const dash = {
  tickets: [
    { key: 'PROJ-1', title: 'Retry device sync', column: 'in-progress', next: 'QA on the sandbox', lastActivity: at(30), repos: [{ pr: { state: 'OPEN', ci: 'FAILURE' } }, { pr: { state: 'MERGED' } }, {}] },
    { key: 'PROJ-2', title: 'Pending one', column: 'in-progress', lastActivity: at(1) },
  ],
  spaces: [{ key: 'PROJ-1', path: '/s/PROJ-1' }, { key: 'nt-tidy-docs', path: '/s/nt-tidy-docs' }],
  sessions: [
    { id: 'a', agent: 'claude', workspace: '/s/PROJ-1-stack/G1', state: 'waiting', detail: 'Plan approval', lastActive: at(4) },
    { id: 'b', agent: 'claude', ticket: 'PROJ-1', state: 'working', lastActive: at(2) },
    { id: 'c', agent: 'claude', ticket: 'nt-tidy-docs', state: 'working', lastActive: at(90), transcript: { title: 'Tidy the onboarding docs' } },
    { id: 'd', agent: 'claude', cwd: '/src/gadget/sub', state: 'idle', lastActive: at(60 * 50), transcript: { lastPrompt: 'why does   the\nindexer stall?' } },
    { id: 'e', agent: 'shell', cwd: '/s/task', state: 'idle' },
  ],
};
const ctx = extra => ({
  projects, dash, now: NOW,
  tabs: [{ path: '/s/PROJ-1', state: 'open', key: 'PROJ-1' }, { path: '/s/PROJ-2', state: 'pending', key: 'PROJ-2', name: 'PROJ-2' }],
  tasks: new Map([['/s/task', 'Write the release notes']]),
  asks: new Map([['/s/pr-9', { kind: 'pr', title: 'Add retries' }]]),
  counts: new Map([['/s/PROJ-1', 12]]),
  groups: g.create([], { name: 'Sync', color: 'green' }, ['/s/PROJ-1', '/s/PROJ-2']).groups,
  ...extra,
});
const byPath = cs => Object.fromEntries(cs.map(c => [c.path, c]));

test('a ticket space folds its stack groups in and tells its ticket\'s ask, lane, next and PRs', () => {
  const cs = byPath(u.cards(ctx()));
  assert.strictEqual(cs['/s/PROJ-1-stack/G1'], undefined, 'a stack group is no card of its own');
  const c = cs['/s/PROJ-1'];
  assert.deepStrictEqual({ key: c.key, kind: c.kind, ask: c.ask, askFrom: c.askFrom, status: c.status, words: c.words, detail: c.detail, sessions: c.sessions, lane: c.lane, next: c.next, changed: c.changed, ago: c.ago, tab: c.tab, group: c.group },
    { key: 'PROJ-1', kind: 'ticket', ask: 'Retry device sync', askFrom: 'ticket', status: 'waiting', words: 'Waiting for you', detail: 'Plan approval', sessions: 2, lane: 'in-progress', next: 'QA on the sandbox', changed: 12, ago: '2m', tab: true, group: { id: 'w1', name: 'Sync', color: 'green' } });
  assert.strictEqual(c.laneName, 'In Progress');
  assert.deepStrictEqual(c.prs, { n: 2, merged: 1, open: 1, failing: 1 });
});

test('a claude whose turn ended on a background shell still running works: it is not the user\'s turn', () => {
  const shell = { ...dash, sessions: [{ id: 'd', agent: 'claude', cwd: '/src/gadget/sub', state: 'idle', detail: 'background shell', lastActive: at(5) }] };
  assert.strictEqual(byPath(u.cards(ctx({ dash: shell })))['/src/gadget'].status, 'working');
});

test('without a ticket the ask comes from the task, the ask space, the conversation title, else the last prompt', () => {
  const cs = byPath(u.cards(ctx()));
  assert.deepStrictEqual(['/s/nt-tidy-docs', '/src/gadget', '/s/task', '/s/pr-9'].map(p => [cs[p].kind, cs[p].ask, cs[p].askFrom, cs[p].status]), [
    ['nt', 'Tidy the onboarding docs', 'session', 'working'],
    ['project', 'why does the indexer stall?', 'prompt', 'turn'],
    ['task', 'Write the release notes', 'task', 'idle'],
    ['pr', 'Add retries', 'ask', ''],
  ]);
  assert.strictEqual(cs['/s/pr-9'].words, 'No session');
  assert.strictEqual(cs['/src/gadget'].ago, '2d');
});

test('a tab still waiting on its ticket session has a card', () => {
  const c = byPath(u.cards(ctx()))['/s/PROJ-2'];
  assert.deepStrictEqual([c.state, c.name, c.ask, c.group.name, c.tab], ['pending', 'PROJ-2', 'Pending one', 'Sync', true]);
});

test('open keeps the workspaces with a tab: open, waiting on their session, or gone', () => {
  const tabs = [{ path: '/s/PROJ-1', state: 'open', key: 'PROJ-1' }, { path: '/s/PROJ-2', state: 'pending', key: 'PROJ-2', name: 'PROJ-2' }, { path: '/s/PROJ-9', state: 'gone', key: 'PROJ-9', name: 'PROJ-9' }];
  assert.deepStrictEqual(u.cards(ctx({ tabs, open: true })).map(c => [c.path, c.state]), [['/s/PROJ-1', 'open'], ['/s/PROJ-2', 'pending'], ['/s/PROJ-9', 'gone']]);
  assert.ok(!u.cards(ctx({ tabs })).some(c => c.path === '/s/PROJ-9'), 'without open: every project, a gone tab none');
});

test('sort puts who waits on you first, then the busy, each most recent first', () => {
  assert.deepStrictEqual(u.sort(u.cards(ctx())).map(c => c.name), ['PROJ-1', 'gadget', 'nt-tidy-docs', 'task', 'PROJ-2', 'pr']);
});

test('match takes every word anywhere, and the status filters', () => {
  const cs = u.cards(ctx());
  const names = (text, f) => cs.filter(c => u.match(c, text, f)).map(c => c.name).sort();
  assert.deepStrictEqual(names('sync retry'), ['PROJ-1']);
  assert.deepStrictEqual(names('SYNC'), ['PROJ-1', 'PROJ-2'], 'the group\'s name matches');
  assert.deepStrictEqual(names('', 'you'), ['PROJ-1', 'gadget']);
  assert.deepStrictEqual(names('', 'working'), ['nt-tidy-docs']);
  assert.deepStrictEqual(names('', 'idle'), ['PROJ-2', 'pr', 'task']);
  assert.deepStrictEqual(u.tally(cs), { all: 6, you: 2, working: 1, idle: 3 });
});

test('sections are the groups in order, then Ungrouped sorted; folded, filtered and empty ones', () => {
  let gs = ctx().groups;
  gs = g.create(gs, { name: 'Empty' }).groups;
  const cs = u.cards(ctx({ groups: gs }));
  const view = secs => secs.map(s => [s.name, s.shut, s.cards.map(c => c.name), s.all]);
  assert.deepStrictEqual(view(u.sections(cs, gs, new Set(['w2']))), [
    ['Sync', false, ['PROJ-1', 'PROJ-2'], 2],
    ['Empty', true, [], 0],
    ['Ungrouped', false, ['gadget', 'nt-tidy-docs', 'task', 'pr'], 4],
  ]);
  assert.deepStrictEqual(view(u.sections(cs, gs, new Set(['w1']), 'gadget')), [['Ungrouped', false, ['gadget'], 4]], 'a filter unfolds and drops what has no match');
  assert.deepStrictEqual(view(u.sections(cs, gs, new Set(), 'empty')), [['Empty', false, [], 0]], 'a group whose name matches stays');
  assert.deepStrictEqual(u.sections(cs, gs)[0].summary, [{ tone: 'waiting', text: '1 needs you' }]);
});

test('cards carry their ticket\'s type and Jira parent', () => {
  const d = { ...dash, tickets: dash.tickets.map(t => (t.key === 'PROJ-1' ? { ...t, type: 'Sub-task', parent: { key: 'PROJ-9', summary: 'Sync', type: 'Story', epic: { key: 'PROJ-5', summary: 'Devices' } } } : t)) };
  const c = u.cards(ctx({ dash: d })).find(x => x.key === 'PROJ-1');
  assert.deepStrictEqual([c.type, c.parent.key], ['Sub-task', 'PROJ-9']);
  assert.ok(u.match(c, 'devices'), 'the filter finds a card by its epic');
});

test('epicSections: a section per epic by key, then No epic, then Other; sub-tasks under their parent', () => {
  const card = (key, status, parent, extra = {}) => ({ path: '/s/' + key, key, name: key, kind: 'ticket', status, activity: 0, ask: key + ' ask', parent, type: '', ...extra });
  const epic = (key, summary) => ({ key, summary, type: 'Epic' });
  const story = (key, summary, e) => ({ key, summary, type: 'Story', epic: e });
  const E10 = epic('PROJ-10', 'Devices'), E2 = epic('PROJ-2', 'Billing');
  const cs = [
    card('PROJ-21', 'idle', E2),
    card('PROJ-11', 'working', E10),
    card('PROJ-12', 'idle', story('PROJ-11', 'Sync', E10), { type: 'Sub-task' }),
    card('PROJ-14', 'waiting', story('PROJ-13', 'Upload', E10), { type: 'Sub-task' }),
    card('PROJ-15', 'idle', story('PROJ-13', 'Upload', E10), { type: 'Sub-task' }),
    card('PROJ-30', 'idle', null),
    card('PROJ-10', 'idle', null, { type: 'Epic', ask: 'Devices' }),
    { path: '/s/nt-x', key: 'nt-x', name: 'nt-x', kind: 'nt', status: '', activity: 0, ask: '' },
  ];
  const d = { epics: [{ key: 'PROJ-10', summary: 'Devices', status: 'In Progress', url: 'https://jira/PROJ-10', total: 8, done: 3, fetched: '2026-11-18' }] };
  const view = secs => secs.map(s => [s.id, s.name, s.items.map(i => (i.card ? '  '.repeat(i.depth) + i.card.key : '^' + i.parent.key)), s.all]);
  const secs = u.epicSections(cs, d, new Set(['e:PROJ-2']));
  assert.deepStrictEqual(view(secs), [
    ['e:PROJ-2', 'PROJ-2', ['PROJ-21'], 1],
    ['e:PROJ-10', 'PROJ-10', ['^PROJ-13', '  PROJ-14', '  PROJ-15', 'PROJ-11', '  PROJ-12', 'PROJ-10'], 5],
    [u.NO_EPIC, 'No epic', ['PROJ-30'], 1],
    [u.OTHER, 'Other', ['nt-x'], 1],
  ]);
  assert.deepStrictEqual(secs.map(s => s.shut), [true, false, false, false]);
  const e = secs[1].epic;
  assert.deepStrictEqual([secs[1].title, e.status, e.url, e.progress.text, /^#/.test(e.color), secs[1].summary[0].text], ['Devices', 'In Progress', 'https://jira/PROJ-10', '3/8', true, '1 needs you']);
  assert.strictEqual(secs[0].epic.progress, null, 'no progress before the epic\'s children are fetched');
  assert.deepStrictEqual(secs[1].cards.map(c => c.key), ['PROJ-14', 'PROJ-15', 'PROJ-11', 'PROJ-12', 'PROJ-10'], 'cards are in the order shown');
  assert.deepStrictEqual(view(u.epicSections(cs, d, new Set(['e:PROJ-10']), 'billing')), [['e:PROJ-2', 'PROJ-2', ['PROJ-21'], 1]], 'an epic\'s summary keeps its section, unfolded');
  assert.deepStrictEqual(view(u.epicSections(cs, d, new Set(), 'upload')), [['e:PROJ-10', 'PROJ-10', ['^PROJ-13', '  PROJ-14', '  PROJ-15'], 5]], 'a story\'s summary finds its sub-tasks');
  assert.deepStrictEqual(u.epicSections([], d), []);
  const kept = u.epicSections(cs, d, new Set(), '', { keepOrder: true }).find(s => s.id === 'e:PROJ-10');
  assert.deepStrictEqual(kept.cards.map(c => c.key), ['PROJ-11', 'PROJ-12', 'PROJ-14', 'PROJ-15', 'PROJ-10'], 'keepOrder keeps the order given, as the strip\'s tabs are');
});

test('epicSections: rank puts the epics in the order the user dragged them into, No epic and Other last', () => {
  const card = (key, e) => ({ path: '/s/' + key, key, name: key, kind: 'ticket', status: '', activity: 0, ask: '', parent: e && { key: e, type: 'Epic' }, type: '' });
  const cs = [card('A-11', 'A-1'), card('A-21', 'A-2'), card('A-31', 'A-3'), card('A-40', null), { path: '/s/nt-x', key: 'nt-x', name: 'nt-x', kind: 'nt', status: '', activity: 0, ask: '' }];
  const ids = rank => u.epicSections(cs, {}, new Set(), '', { rank }).map(s => s.id);
  assert.deepStrictEqual(ids([]), ['e:A-1', 'e:A-2', 'e:A-3', u.NO_EPIC, u.OTHER], 'by key without a rank');
  assert.deepStrictEqual(ids(['e:A-3', 'e:A-1']), ['e:A-3', 'e:A-1', 'e:A-2', u.NO_EPIC, u.OTHER], 'the ranked first, in its order, the rest by key');
  assert.deepStrictEqual(ids(['e:A-9', 'e:A-2', u.OTHER]), ['e:A-2', 'e:A-1', 'e:A-3', u.NO_EPIC, u.OTHER], 'an epic not shown, or Other, ranked changes nothing else');
});

test('rankAfterMove: the shown epics in their new order, then the ranked ones not shown', () => {
  const shown = ['e:A-1', 'e:A-2', 'e:A-3'];
  assert.deepStrictEqual(u.rankAfterMove([], shown, 'e:A-3', 0), ['e:A-3', 'e:A-1', 'e:A-2']);
  assert.deepStrictEqual(u.rankAfterMove([], shown, 'e:A-1', 2), ['e:A-2', 'e:A-3', 'e:A-1'], 'the index is among the others');
  assert.deepStrictEqual(u.rankAfterMove(['e:A-9', 'e:A-2'], shown, 'e:A-1', 9), ['e:A-2', 'e:A-3', 'e:A-1', 'e:A-9'], 'an index past the end puts it last; a closed epic keeps its place after');
  assert.deepStrictEqual(u.rankAfterMove('junk', shown, 'e:A-2', -1), ['e:A-2', 'e:A-1', 'e:A-3']);
});

test('reviewAuthor: the author of most of the PRs, a tie to whoever\'s PR comes first, their name if one says it', () => {
  const pr = (author, authorName) => ({ author, authorName });
  assert.deepStrictEqual(u.reviewAuthor([pr('bo-dev'), pr('ana-dev', 'Ana Lee'), pr('ANA-DEV')]), { login: 'ana-dev', name: 'Ana Lee' }, 'logins ignore case');
  assert.deepStrictEqual(u.reviewAuthor([pr('bo-dev'), pr('ana-dev'), pr('ana-dev'), pr('bo-dev')]), { login: 'bo-dev', name: 'bo-dev' }, 'a tie goes to the first PR\'s author');
  assert.deepStrictEqual(u.reviewAuthor([pr(''), pr('cy-dev'), {}]), { login: 'cy-dev', name: 'cy-dev' }, 'PRs naming none count for nobody');
  assert.deepStrictEqual([u.reviewAuthor([pr(''), null]), u.reviewAuthor(undefined)], [null, null]);
});

test('a review space\'s card carries its author; byScope and scopeCounts split the work from the review spaces', () => {
  const asks = new Map([['/s/pr-9', { kind: 'pr', title: 'Add retries' }],
    ['/s/review-proj-7', { kind: 'review', key: 'PROJ-7', title: 'Sync fixes', prs: [{ author: 'ana-dev', authorName: 'Ana Lee' }] }]]);
  const cs = u.cards(ctx({ asks, projects: [...projects, { id: 'p7', name: 'review-proj-7', path: '/s/review-proj-7' }] }));
  const rv = cs.find(c => c.path === '/s/review-proj-7');
  assert.deepStrictEqual([rv.kind, rv.key, rv.author], ['review', 'PROJ-7', { login: 'ana-dev', name: 'Ana Lee' }]);
  assert.strictEqual(cs.find(c => c.path === '/s/pr-9').author, null, 'a PR space has no author section');
  assert.ok(u.match(rv, 'ana lee') && u.match(rv, 'ana-dev'), 'the filter finds a review space by its author');
  const paths = o => ({ work: o.work.map(c => c.name), reviews: o.reviews.map(c => c.name) });
  const work = cs.filter(c => c.kind !== 'review').map(c => c.name);
  assert.deepStrictEqual(paths(u.byScope(cs, 'work')), { work, reviews: [] });
  assert.deepStrictEqual(paths(u.byScope(cs, 'reviews')), { work: [], reviews: ['review-proj-7'] });
  assert.deepStrictEqual(paths(u.byScope(cs, 'all')), { work, reviews: ['review-proj-7'] });
  assert.deepStrictEqual(paths(u.byScope(cs, 'junk')), { work, reviews: ['review-proj-7'] }, 'an unknown tab is All');
  assert.deepStrictEqual(u.scopeCounts(cs), { work: work.length, reviews: 1, all: work.length + 1 });
  assert.deepStrictEqual([u.scopeOf('reviews'), u.scopeOf(''), u.SCOPE_DEFAULT, u.SCOPES.map(x => x.name)], ['reviews', 'all', 'all', ['Work', 'Reviews', 'All']]);
});

test('authorSections: an author\'s section each, by name, then Unknown author; folded and filtered', () => {
  const card = (name, author, status = '', activity = 0) => ({ path: '/s/' + name, key: name, name, kind: 'review', status, activity, ask: '', author });
  const ana = { login: 'ana-dev', name: 'Ana Lee' }, zed = { login: 'zed', name: 'zed' }, bo = { login: 'bo-dev', name: 'Bo Kim' };
  const cs = [card('review-a', zed), card('review-b', ana, '', 5), card('review-c', null), card('review-d', ana, 'waiting', 1), card('review-e', bo)];
  const view = secs => secs.map(s => [s.id, s.name, s.title, s.cards.map(c => c.name), s.all, s.shut]);
  assert.deepStrictEqual(view(u.authorSections(cs)), [
    ['a:ana-dev', 'Ana Lee', 'ana-dev', ['review-d', 'review-b'], 2, false],
    ['a:bo-dev', 'Bo Kim', 'bo-dev', ['review-e'], 1, false],
    ['a:zed', 'zed', '', ['review-a'], 1, false],
    [u.NO_AUTHOR, 'Unknown author', '', ['review-c'], 1, false],
  ], 'who waits on you first in a section; a login with no other name has no title');
  const secs = u.authorSections(cs, new Set(['a:bo-dev']));
  assert.deepStrictEqual([secs[1].shut, secs[0].summary, secs[0].items.map(i => [i.card.name, i.depth])], [true, [{ tone: 'waiting', text: '1 needs you' }], [['review-d', 0], ['review-b', 0]]]);
  assert.deepStrictEqual(view(u.authorSections(cs, new Set(['a:ana-dev']), 'lee')), [['a:ana-dev', 'Ana Lee', 'ana-dev', ['review-d', 'review-b'], 2, false]], 'an author\'s name keeps all of theirs, unfolded');
  assert.deepStrictEqual(view(u.authorSections(cs, new Set(), 'review-e')), [['a:bo-dev', 'Bo Kim', 'bo-dev', ['review-e'], 1, false]]);
  assert.deepStrictEqual(u.authorSections([]), []);
});

test('ago says how long ago in a word', () => {
  assert.deepStrictEqual([0, 30e3, 5 * 60e3, 3 * 3600e3, 2 * 86400e3, 30 * 86400e3].map(d => u.ago(d ? NOW - d : 0, NOW)), ['', 'now', '5m', '3h', '2d', '4w']);
});
