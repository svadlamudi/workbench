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
  assert.deepStrictEqual({ key: c.key, kind: c.kind, ask: c.ask, askFrom: c.askFrom, status: c.status, words: c.words, detail: c.detail, sessions: c.sessions, lane: c.lane, next: c.next, changed: c.changed, minutes: Math.floor((NOW - c.activity) / 60e3), tab: c.tab, group: c.group },
    { key: 'PROJ-1', kind: 'ticket', ask: 'Retry device sync', askFrom: 'ticket', status: 'waiting', words: 'Asks you', detail: 'Plan approval', sessions: 2, lane: 'in-progress', next: 'QA on the sandbox', changed: 12, minutes: 2, tab: true, group: { id: 'w1', name: 'Sync', color: 'green' } });
  assert.strictEqual(c.laneName, 'In Progress');
  assert.deepStrictEqual(c.prs, { n: 2, merged: 1, open: 1, failing: 1 });
});

test('a claude whose turn ended on a background shell still running works: it is not the user\'s turn', () => {
  const shell = { ...dash, sessions: [{ id: 'd', agent: 'claude', cwd: '/src/gadget/sub', state: 'idle', detail: 'background shell', lastActive: at(5) }] };
  assert.strictEqual(byPath(u.cards(ctx({ dash: shell })))['/src/gadget'].status, 'working');
});

test('a busy plain shell never makes a workspace work: the status is its agents\' (D40)', () => {
  const busy = extra => byPath(u.cards(ctx({ dash: { ...dash, sessions: [...dash.sessions.filter(s => s.id !== 'e' && s.id !== 'c'), ...extra] } })));
  const shell = (cwd, state = 'working') => ({ id: 'sh' + cwd, agent: 'shell', cwd, state, lastActive: at(1), tmux: { session: 'x-sh', kind: 'shell' } });
  const idle = { id: 'c', agent: 'claude', ticket: 'nt-tidy-docs', state: 'idle', detail: 'interrupted', lastActive: at(90) };
  assert.deepStrictEqual((c => [c.status, c.words, c.sessions])(busy([shell('/s/task')])['/s/task']), ['idle', u.WORDS.idle, 1], 'a busy shell alone');
  assert.deepStrictEqual((c => [c.status, c.sessions])(busy([idle, shell('/s/nt-tidy-docs')])['/s/nt-tidy-docs']), ['idle', 2], 'a busy shell beside an idle agent');
  assert.strictEqual(busy([idle, shell('/s/nt-tidy-docs', 'waiting')])['/s/nt-tidy-docs'].status, 'idle', 'a shell waiting on input asks nothing of you');
  assert.strictEqual(busy([{ ...idle, state: 'working', detail: '' }, shell('/s/nt-tidy-docs', 'idle')])['/s/nt-tidy-docs'].status, 'working', 'its agent at work still works');
  assert.strictEqual(busy([{ id: 'x', agent: 'codex', cwd: '/s/task', state: 'working' }])['/s/task'].status, 'working', 'a codex counts');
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
  assert.strictEqual(Math.floor((NOW - cs['/src/gadget'].activity) / 86400e3), 2);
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

// byStatus is a place from a card's leading session, standing in for steputil.placeOf in the cases
// that build cards with no inventory items behind them
const byStatus = c => ({ waiting: 'you', turn: 'you', working: 'working', starting: 'working' })[c.status] || 'idle';

test('sort puts who waits on you first, then the busy, each most recent first', () => {
  assert.deepStrictEqual(u.sort(u.cards(ctx()), byStatus).map(c => c.name), ['PROJ-1', 'gadget', 'nt-tidy-docs', 'PROJ-2', 'pr', 'task']);
});

test('sort: by place in the chips\' order, then the most recent, then by name; with no place by activity alone (M3)', () => {
  const cs = [['a', 5], ['b', 1], ['c', 9], ['d', 7]].map(([name, activity]) => ({ name, activity }));
  const at = { a: 'idle', b: 'you', c: 'working', d: 'you' };
  assert.deepStrictEqual(u.sort(cs, c => at[c.name]).map(c => c.name), ['d', 'b', 'c', 'a']);
  assert.deepStrictEqual(u.sort(cs).map(c => c.name), ['c', 'd', 'a', 'b']);
});

test('summary: who needs you is the You chip\'s set, then who an agent works in (M3)', () => {
  const of = places => places.map((p, i) => ({ name: 'w' + i, p }));
  const sum = places => u.summary(of(places), c => c.p);
  assert.deepStrictEqual(sum(['you', 'you', 'working', 'stopped', 'idle']), [{ tone: 'waiting', text: '2 need you' }, { tone: 'working', text: '1 working' }]);
  assert.deepStrictEqual(sum(['you']), [{ tone: 'waiting', text: '1 needs you' }]);
  assert.deepStrictEqual(sum(['stopped']), []);
});

test('a card leads with the one session ranking: one asking you first, then one at work before a turn that merely ended (M3, N-T6)', () => {
  const lead = states => { const c = u.cards(ctx({ dash: { ...dash, sessions: states.map((state, i) => ({ id: 'lead-' + i, name: 'lead-' + i, cwd: '/s/task', state, agent: 'claude', tmux: { kind: 'claude', session: 'lead-' + i } })) } })).find(x => x.path === '/s/task'); return [c.status, c.words]; };
  assert.deepStrictEqual(lead(['idle', 'working']), ['working', 'Working']);
  assert.deepStrictEqual(lead(['working', 'waiting']), ['waiting', 'Asks you']);
});

test('match takes every word anywhere', () => {
  const cs = u.cards(ctx());
  const names = text => cs.filter(c => u.match(c, text)).map(c => c.name).sort();
  assert.deepStrictEqual(names('sync retry'), ['PROJ-1']);
  assert.deepStrictEqual(names('SYNC'), ['PROJ-1', 'PROJ-2'], 'the group\'s name matches');
  assert.deepStrictEqual(names('').length, 6, 'no words keep every one');
});

test('sections are the groups in order, then Ungrouped sorted; folded, filtered and empty ones', () => {
  let gs = ctx().groups;
  gs = g.create(gs, { name: 'Empty' }).groups;
  const cs = u.cards(ctx({ groups: gs }));
  const view = secs => secs.map(s => [s.name, s.shut, s.cards.map(c => c.name), s.all]);
  assert.deepStrictEqual(view(u.sections(cs, gs, new Set(['w2']), '', { placeOf: byStatus })), [
    ['Sync', false, ['PROJ-1', 'PROJ-2'], 2],
    ['Empty', true, [], 0],
    ['Ungrouped', false, ['gadget', 'nt-tidy-docs', 'pr', 'task'], 4],
  ]);
  assert.deepStrictEqual(view(u.sections(cs, gs, new Set(['w1']), 'gadget')), [['Ungrouped', false, ['gadget'], 4]], 'a filter unfolds and drops what has no match');
  assert.deepStrictEqual(view(u.sections(cs, gs, new Set(), 'empty')), [['Empty', false, [], 0]], 'a group whose name matches stays');
  assert.deepStrictEqual(u.sections(cs, gs, undefined, '', { placeOf: byStatus })[0].summary, [{ tone: 'waiting', text: '1 needs you' }]);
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
  const secs = u.epicSections(cs, d, new Set(['e:PROJ-2']), '', { placeOf: byStatus });
  assert.deepStrictEqual(view(secs), [
    ['e:PROJ-2', 'PROJ-2', ['PROJ-21'], 1],
    ['e:PROJ-10', 'PROJ-10', ['^PROJ-13', '  PROJ-14', '  PROJ-15', 'PROJ-11', '  PROJ-12', 'PROJ-10'], 5],
    [u.NO_EPIC, 'No epic', ['PROJ-30'], 1],
    [u.OTHER, 'Other', ['nt-x'], 1],
  ]);
  assert.deepStrictEqual(secs.map(s => s.shut), [true, false, false, false]);
  const e = secs[1].epic;
  assert.deepStrictEqual([secs[1].title, e.status, e.url, e.progress.text, /^var\(--g-/.test(e.color), secs[1].summary[0].text], ['Devices', 'In Progress', 'https://jira/PROJ-10', '3/8', true, '1 needs you']);
  assert.strictEqual(secs[0].epic.progress, null, 'no progress before the epic\'s children are fetched');
  assert.deepStrictEqual(secs[1].cards.map(c => c.key), ['PROJ-14', 'PROJ-15', 'PROJ-11', 'PROJ-12', 'PROJ-10'], 'cards are in the order shown');
  assert.deepStrictEqual(view(u.epicSections(cs, d, new Set(['e:PROJ-10']), 'billing')), [['e:PROJ-2', 'PROJ-2', ['PROJ-21'], 1]], 'an epic\'s summary keeps its section, unfolded');
  assert.deepStrictEqual(view(u.epicSections(cs, d, new Set(), 'upload', { placeOf: byStatus })), [['e:PROJ-10', 'PROJ-10', ['^PROJ-13', '  PROJ-14', '  PROJ-15'], 5]], 'a story\'s summary finds its sub-tasks');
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
  assert.deepStrictEqual(view(u.authorSections(cs, undefined, '', { placeOf: byStatus })), [
    ['a:ana-dev', 'Ana Lee', 'ana-dev', ['review-d', 'review-b'], 2, false],
    ['a:bo-dev', 'Bo Kim', 'bo-dev', ['review-e'], 1, false],
    ['a:zed', 'zed', '', ['review-a'], 1, false],
    [u.NO_AUTHOR, 'Unknown author', '', ['review-c'], 1, false],
  ], 'who waits on you first in a section; a login with no other name has no title');
  const secs = u.authorSections(cs, new Set(['a:bo-dev']), '', { placeOf: byStatus });
  assert.deepStrictEqual([secs[1].shut, secs[0].summary, secs[0].items.map(i => [i.card.name, i.depth])], [true, [{ tone: 'waiting', text: '1 needs you' }], [['review-d', 0], ['review-b', 0]]]);
  assert.deepStrictEqual(view(u.authorSections(cs, new Set(['a:ana-dev']), 'lee', { placeOf: byStatus })), [['a:ana-dev', 'Ana Lee', 'ana-dev', ['review-d', 'review-b'], 2, false]], 'an author\'s name keeps all of theirs, unfolded');
  assert.deepStrictEqual(view(u.authorSections(cs, new Set(), 'review-e')), [['a:bo-dev', 'Bo Kim', 'bo-dev', ['review-e'], 1, false]]);
  assert.deepStrictEqual(u.authorSections([]), []);
});

test('the Tree\'s and the Map\'s chips are one set, a chip a place, in steputil\'s words; chipId names them, waiting being Blocked', () => {
  assert.deepStrictEqual(u.MAP_CHIPS.map(f => f.id), ['you', 'stopped', 'agents', 'blocked', 'idle', 'done', 'parked', 'quiet']);
  assert.deepStrictEqual(u.MAP_CHIPS.map(f => f.name), ['You', 'Stopped', 'Working', 'Blocked', 'Idle', 'Done', 'Parked', 'Quiet']);
  assert.deepStrictEqual(u.MAP_CHIPS.map(f => f.tip).filter(t => /parked/i.test(t)), ['Parked by you: nothing runs until you take it up again'], 'Parked is by hand only');
  assert.deepStrictEqual(['waiting', 'blocked', 'quiet', 'all', 'bogus'].map(u.chipId), ['blocked', 'blocked', 'quiet', 'all', 'all']);
  assert.deepStrictEqual(['you', 'stopped', 'working', 'waiting', 'idle', 'done', 'parked', 'quiet'].map(u.mapChipOf), ['you', 'stopped', 'agents', 'blocked', 'idle', 'done', 'parked', 'quiet']);
  assert.strictEqual(u.keepsMap('waiting', 'waiting'), true, 'an old id keeps as its chip');
  assert.deepStrictEqual(u.chipCounts(['you', 'stopped', 'stopped', 'idle']), { you: 1, stopped: 2, idle: 1 });
});

// ---- one list for the Tree and the rail, the rail's labels and spines

const navItem = (key, over = {}) => ({ path: '/ws/' + key, key, name: key, kind: 'ticket', title: key + ' title', since: new Date(NOW - 5 * 60e3).toISOString(), ...over });
const EPIC = { key: 'PROJ-40', type: 'Epic', summary: 'Q3 MVP Checkout' };
const NAV_ITEMS = [
  navItem('PROJ-12', { ticket: { parent: EPIC } }),
  navItem('PROJ-14'),
  navItem('nt-tidy-docs', { kind: 'nt' }),
  navItem('review-proj-31', { kind: 'review', author: { login: 'alex', name: 'Alex Doe' } }),
  navItem('PROJ-31-request', { kind: 'review-request', author: { login: 'alex', name: 'Alex Doe' } }),
  navItem('PROJ-9', { archived: true }),
];
const railOf = (items, opts) => u.railGroups(u.navCards(items), opts);

test('navCards lists every item of the inventory once, without the archived, a review request as a review', () => {
  const cs = u.navCards(NAV_ITEMS);
  assert.deepStrictEqual(cs.map(c => [c.name, c.kind]), [['PROJ-12', 'ticket'], ['PROJ-14', 'ticket'], ['nt-tidy-docs', 'nt'], ['review-proj-31', 'review'], ['PROJ-31-request', 'review']]);
  assert.strictEqual(Math.floor((NOW - cs[0].activity) / 60e3), 5);
  const own = { path: '/ws/PROJ-12', words: 'Working', name: 'own' };
  assert.strictEqual(u.cardOfItem({ path: '/ws/PROJ-12', card: own }), own);
});

test('the rail lists the same workspaces as the Tree, in the same order, by groups and by epic', () => {
  const groups = [{ id: 'w1', name: 'My tickets', color: 'blue', paths: ['/ws/PROJ-14'] }];
  for (const opts of [{ by: 'groups', groups }, { by: 'epic', groups, dash: { epics: [] } }]) {
    const cs = u.navCards(NAV_ITEMS);
    assert.deepStrictEqual(u.railGroups(cs, opts).flatMap(g => g.cards.map(c => c.path)), u.treeOrder(cs, opts));
    assert.strictEqual(u.treeOrder(cs, opts).length, 5);
  }
  assert.deepStrictEqual(railOf(NAV_ITEMS, { by: 'epic' }).map(g => g.kind), ['epic', 'loose', 'loose', 'reviews']);
  assert.deepStrictEqual(railOf(NAV_ITEMS, { by: 'groups', groups }).map(g => [g.kind, g.cards.length]), [['group', 1], ['loose', 2], ['reviews', 2]]);
});

test('railLabel grows with the group: an epic is its number alone while small, then its short name', () => {
  const epic = { kind: 'epic', key: 'PROJ-40', title: 'Q3 MVP Checkout Pre-Launch' };
  assert.deepStrictEqual([1, 2].map(n => u.railLabel(epic, n)).map(l => [l.num, l.name]), [['40', ''], ['40', '']]);
  assert.deepStrictEqual([u.railLabel(epic, 3).num, u.railLabel(epic, 3).name], ['40', 'Checkout']);
  assert.strictEqual(u.railLabel(epic, 6).name, 'Checkout Pre-Launch');
  assert.strictEqual(u.railLabel(epic, 1).tip, 'PROJ-40 · Q3 MVP Checkout Pre-Launch');
  assert.strictEqual(u.railLabel({ kind: 'group', name: 'My tickets', short: 'Mine' }, 2).name, 'Mine');
  assert.deepStrictEqual([u.railLabel({ kind: 'reviews', name: 'Reviews' }, 1).name, u.railLabel({ kind: 'reviews', name: 'Reviews' }, 1).word], ['Reviews', true]);
});

test('shortTitle drops the tags before a name and what precedes a colon; numberOf drops the project', () => {
  assert.deepStrictEqual(['Q3 MVP Checkout', 'Post-Launch: Exports', 'QA'].map(u.shortTitle), ['Checkout', 'Exports', 'QA']);
  assert.deepStrictEqual(['PROJ-1104', 'nt-tidy', ''].map(u.numberOf), ['1104', '', '']);
});

test('the section of no group has one name, Ungrouped, and none at all when there are no groups', () => {
  const loose = { kind: 'loose', name: u.UNGROUPED };
  assert.strictEqual(u.UNGROUPED, 'Ungrouped');
  assert.deepStrictEqual([1, 2, 3, 6].map(n => u.railLabel(loose, n).name), ['', 'Ungrouped', 'Ungrouped', 'Ungrouped'], 'the word or nothing: never another word for it');
  assert.strictEqual(u.railLabel(loose, 1).tip, 'Ungrouped: in no group of yours');
  assert.strictEqual(u.twoLineLabel(loose).name, 'Ungrouped');
  assert.deepStrictEqual([u.railLabel({ ...loose, lone: true }, 6).name, u.twoLineLabel({ ...loose, lone: true }).name], ['', '']);
  const c = (path, kind = 'ticket') => ({ path, kind, key: path, name: path, state: 'idle', rank: 0 });
  const cs = [c('/a'), c('/b')];
  const flags = gs => u.railGroups(cs, { groups: gs }).map(g => [g.kind, g.name, g.lone]);
  assert.deepStrictEqual(flags([]), [['loose', 'Ungrouped', true]]);
  assert.deepStrictEqual(flags([{ id: 'g1', name: 'Mine', paths: ['/a'] }]), [['group', 'Mine', false], ['loose', 'Ungrouped', false]]);
  assert.deepStrictEqual(flags([{ id: 'g1', name: 'Empty', paths: [] }]), [['loose', 'Ungrouped', true]], 'a group with no workspace on the rail names nothing');
  assert.strictEqual(u.sections(cs, []).pop().name, u.UNGROUPED, 'the Tree reads the same constant');
});

test('twoLineLabel is the number over at most 11 characters of the short name', () => {
  const l = u.twoLineLabel({ kind: 'epic', key: 'PROJ-656', title: 'Q3 Billing Post-Launch' });
  assert.deepStrictEqual([l.num, l.name], ['656', 'Billing']);
  assert.strictEqual(u.twoLineLabel({ kind: 'loose', name: 'No epic' }).word, true);
});

test('spineColor is steady per epic, muted, and never a state colour; none for No epic, Other and Reviews', () => {
  const STATE_HUES = ['#ff9800', '#4fc3f7', '#ffd54f', '#81c784', '#e57373'];
  const a = u.spineColor({ kind: 'epic', key: 'PROJ-40' });
  assert.strictEqual(a, u.spineColor({ kind: 'epic', key: 'PROJ-40' }));
  assert.ok(u.SPINES.includes(a));
  assert.ok(u.SPINES.every(c => !STATE_HUES.includes(c.toLowerCase())));
  assert.deepStrictEqual(['loose', 'reviews'].map(kind => u.spineColor({ kind })), ['', '']);
  assert.ok(u.spineColor({ kind: 'group', color: 'blue' }));
});

test('treeChips: one filter row, a chip per state that has workspaces, Reviews among them, no All and no second total', () => {
  const ids = cs => cs.filter(c => !c.off).map(c => `${c.id}:${c.n}${c.on ? '*' : ''}`);
  assert.deepStrictEqual(ids(u.treeChips({ all: 10, you: 5, stopped: 2, agents: 0, blocked: 0, idle: 3 }, 'all')), ['you:5', 'stopped:2', 'idle:3'], 'Stopped has its own chip whenever a workspace is stopped');
  assert.deepStrictEqual(ids(u.treeChips({ all: 10, you: 5, agents: 2, blocked: 1, idle: 2 }, 'you', { reviews: 3 })), ['you:5*', 'agents:2', 'blocked:1', 'idle:2', 'reviews:3']);
  assert.deepStrictEqual(ids(u.treeChips({ you: 0, agents: 0 }, 'agents')), ['agents:0*'], 'the chip picked stays when its last workspace leaves');
  assert.deepStrictEqual(ids(u.treeChips({ you: 1 }, 'all', { reviews: 0, scope: 'reviews' })), ['you:1', 'reviews:0*'], 'Reviews stays while it is what shows');
  assert.deepStrictEqual(ids(u.treeChips({ you: 1 }, 'all', { reviews: 2, withReviews: false })), ['you:1']);
  assert.deepStrictEqual(u.treeChips(null, 'nope'), []);
  const withLoose = u.treeChips({ you: 7, idle: 1 }, 'all', { loose: 1 });
  assert.deepStrictEqual([ids(withLoose), /1 of them an ask of no workspace/.test(withLoose[0].tip)], [['you:8', 'idle:1'], true], 'You counts the asks of no workspace, as Home does (N-15)');
  assert.deepStrictEqual(ids(u.treeChips({ idle: 1 }, 'all', { loose: 2 })), ['you:2', 'idle:1'], 'a loose ask alone shows You');
});

test('treeChips: a chip with none stands at 0, off, saying why, but the one picked; Reviews too (w127d2)', () => {
  const offs = cs => cs.map(c => `${c.id}:${c.n}${c.off ? ' off: ' + c.off : ''}`);
  for (const [name, chips, want] of [
    ['every bucket stands, the empty ones off', u.treeChips({ you: 2, idle: 1 }, 'all'), ['you:2', 'stopped:0 off: No workspace is stopped right now', 'agents:0 off: No workspace is working right now',
      'blocked:0 off: No workspace is blocked right now', 'idle:1', 'done:0 off: No workspace is done right now', 'parked:0 off: No workspace is parked right now',
      'quiet:0 off: No workspace is quiet right now', 'reviews:0 off: No review spaces']],
    ['You with none says no workspace waits on you; the one picked stays on at none', u.treeChips({ idle: 1 }, 'parked', { withReviews: false }), ['you:0 off: No workspace waits on you right now',
      'stopped:0 off: No workspace is stopped right now', 'agents:0 off: No workspace is working right now', 'blocked:0 off: No workspace is blocked right now', 'idle:1',
      'done:0 off: No workspace is done right now', 'parked:0', 'quiet:0 off: No workspace is quiet right now']],
    ['Reviews on at none is not off', u.treeChips({ you: 1 }, 'all', { scope: 'reviews' }).slice(-1), ['reviews:0']],
  ]) assert.deepStrictEqual(offs(chips), want, name);
  const off = u.treeChips({ you: 1 }, 'all').find(c => c.id === 'done');
  assert.strictEqual(off.tip, off.off, 'an off chip\'s tip is why');
});

// ---- the map (mapview.js): areas sized from the tiles that fit, tiles as real state

test('a map area holds its tiles inside its border: as many a row as fit, rows from that count', () => {
  const M = u.MAP, inner = w => w - M.borderL - M.borderR - 2 * M.padX;
  const fits = (w, per) => per * M.tileW + (per - 1) * M.gap <= inner(w);
  for (const n of [0, 1, 2, 3, 4, 7, 11]) {
    const a = u.mapAreaSize(n);
    assert.ok(fits(a.w, Math.min(Math.max(n, 1), M.perRow)), `${n} tiles fit across`);
    assert.strictEqual(u.mapPerRow(a.w), n >= M.perRow ? M.perRow : u.mapPerRow(a.w), `${n}: the row its width holds is the row counted`);
    const rows = Math.max(1, Math.ceil(n / a.perRow));
    assert.strictEqual(a.h, 2 * M.borderY + M.padTop + M.padBottom + rows * M.tileH + (rows - 1) * M.gap, `${n} tiles: ${rows} rows tall`);
  }
  assert.deepStrictEqual([u.mapAreaSize(7).perRow, u.mapAreaSize(7).h], [3, u.mapAreaSize(9).h], 'eleven tiles\' Ungrouped of the audit: three rows of three');
  const narrow = u.mapAreaSize(5, 470);
  assert.deepStrictEqual([narrow.perRow, narrow.w, narrow.h], [2, 470, u.mapAreaSize(6, 470).h], 'a width the user drew: two a row, three rows for five');
  assert.strictEqual(u.mapAreaSize(1, 100).w, u.mapAreaSize(1).w, 'never narrower than a tile');
});

test('the minimap\'s dots sit on their tiles; it hides while the whole map shows', () => {
  const rect = { x: 20, y: 20, ...u.mapAreaSize(4) };
  const M = u.MAP;
  assert.deepStrictEqual(u.mapTileCenter(rect, 0), { x: 20 + M.borderL + M.padX + M.tileW / 2, y: 20 + M.borderY + M.padTop + M.tileH / 2 });
  assert.deepStrictEqual(u.mapTileCenter(rect, 3), { x: 20 + M.borderL + M.padX + M.tileW / 2, y: 20 + M.borderY + M.padTop + M.tileH + M.gap + M.tileH / 2 }, 'the fourth starts the second row');
  const b = { x: 20, y: 20, w: 1300, h: 600 };
  assert.strictEqual(u.mapFits(b, { x: 0, y: 0, z: 1 }, 1400, 700), true);
  assert.strictEqual(u.mapFits(b, { x: -200, y: 0, z: 1 }, 1400, 700), false, 'panned off the left');
  assert.strictEqual(u.mapFits(b, { x: 0, y: 0, z: 1.5 }, 1400, 700), false, 'zoomed past the edges');
  assert.strictEqual(u.mapFits(b, { x: 0, y: 0, z: 1 }, 1000, 700), false, 'a narrower window');
});

test('a tile\'s stage bar: a segment a step, where it is in words', () => {
  const steps = ['Start', 'Research', 'Plan', 'Build'].map((label, i) => ({ id: label.toLowerCase(), label, done: i < 2, cur: i === 2 }));
  assert.deepStrictEqual(u.stageBar({ steps }), { segs: ['done', 'done', 'cur', 'todo'], tip: 'Plan: step 3 of 4' });
  assert.deepStrictEqual(u.stageBar({ steps: steps.map(s => ({ ...s, done: true, cur: false })) }).tip, 'Done: all 4 steps');
  assert.strictEqual(u.stageBar(null), null, 'a plain project has no stage');
  assert.strictEqual(u.stageBar({ steps: [] }), null);
  assert.strictEqual(u.stageBar({ steps: steps.slice(0, 1) }), null, 'one step is no bar');
});

test('a card\'s Next only when it adds to what the card says already', () => {
  assert.strictEqual(u.nextLine('Done', ['Done', 'Done']), '', '"Next Done" under Done');
  assert.strictEqual(u.nextLine('Parked', ['Idle', 'Parked']), '');
  assert.strictEqual(u.nextLine('Research', ['Working', 'In Progress', 'Research']), '', 'the stage it is at');
  assert.strictEqual(u.nextLine('Reply to the session', ['Reply']), '', 'the step pill says it');
  assert.strictEqual(u.nextLine('Next: merged', ['Merged']), '');
  assert.strictEqual(u.nextLine('Answer the plan\'s two decisions', ['Decide', 'Plan']), 'Answer the plan\'s two decisions', 'a step of its own stays');
  assert.strictEqual(u.nextLine('', ['Done']), '');
  assert.strictEqual(u.nextLine('Run QA on the sandbox', []), 'Run QA on the sandbox');
});

test('the map flows its areas over the canvas\'s columns; on a wide one the biggest spreads into the room left', () => {
  const two = u.mapLayout([{ id: 'u', n: 10 }, { id: 'p', n: 1 }], { columns: 2 });
  assert.deepStrictEqual(two.map(r => [r.id, r.rect.x, r.rect.w]), [['u', 20, u.mapAreaSize(10).w], ['p', 20 + u.mapAreaSize(3).w + 30, u.mapAreaSize(1).w]], 'two columns: three tiles a row');
  const three = u.mapLayout([{ id: 'u', n: 10 }, { id: 'p', n: 1 }], { columns: 3 });
  assert.strictEqual(u.mapPerRow(three[0].rect.w), 6, 'a third column free: Ungrouped six a row');
  assert.ok(three[0].rect.x + three[0].rect.w < three[1].rect.x, 'Parked after it, no overlap');
  assert.strictEqual(three[0].rect.h, u.mapAreaSize(12, three[0].rect.w).h, 'two rows');
  const small = u.mapLayout([{ id: 'a', n: 2 }, { id: 'b', n: 1 }], { columns: 4 });
  assert.deepStrictEqual(small.map(r => r.rect.w), [u.mapAreaSize(2).w, u.mapAreaSize(1).w], 'areas that fit their row stay as they are');
  const kept = u.mapLayout([{ id: 'g', n: 5 }, { id: 'u', n: 4 }], { columns: 3, kept: { g: { x: 400, y: 300, w: 470, h: 10 } } });
  assert.deepStrictEqual(kept[0].rect, { x: 400, y: 300, w: 470, h: u.mapAreaSize(5, 470).h }, 'a kept area keeps its place and width, grown to hold its tiles');
  assert.strictEqual(u.mapPerRow(kept[1].rect.w), 4, 'the one laid out takes the free columns');
  const rows = u.mapLayout([{ id: 'a', n: 3 }, { id: 'b', n: 3 }, { id: 'c', n: 2 }], { columns: 2 });
  assert.deepStrictEqual(rows.map(r => [r.rect.x, r.rect.y]), [[20, 20], [20 + u.mapAreaSize(3).w + 30, 20], [20, 20 + u.mapAreaSize(3).h + 30]], 'the next area goes under the shortest column');
});

test('given the canvas width, the biggest area fills the room the others leave, in whole tiles', () => {
  const fill = (n, width, columns) => u.mapLayout([{ id: 'u', n }, { id: 'p', n: 1 }], { columns, width });
  const at1280 = fill(34, 1206, 2);
  assert.strictEqual(u.mapPerRow(at1280[0].rect.w), 4, '1280: four a row beside a one-tile Parked, not three');
  assert.strictEqual(at1280[1].rect.x, at1280[0].rect.x + at1280[0].rect.w + 30, 'Parked right after it');
  assert.ok(at1280[1].rect.x + at1280[1].rect.w <= 1206 - 20, 'inside the canvas');
  const at2560 = fill(34, 2486, 3);
  assert.strictEqual(u.mapPerRow(at2560[0].rect.w), 10, '2560: ten a row, not six');
  assert.ok(at2560[1].rect.x + at2560[1].rect.w <= 2486 - 20, 'Parked still inside');
  const few = fill(5, 2486, 3);
  assert.strictEqual(u.mapPerRow(few[0].rect.w), 5, 'no wider than its tiles');
  const groups = u.mapLayout([{ id: 'u', n: 20 }, { id: 'a', n: 4 }, { id: 'b', n: 2 }], { columns: 3, width: 2486 });
  const [big, a, b] = groups.map(r => r.rect);
  assert.ok(big.x + big.w < Math.min(a.x, b.x), 'the others stay to its right');
  assert.ok(a.x + a.w <= 2486 - 20 && b.x + b.w <= 2486 - 20, 'and inside the canvas');
  const narrow = u.mapLayout([{ id: 'u', n: 10 }, { id: 'p', n: 1 }], { columns: 2, width: 700 });
  assert.strictEqual(u.mapPerRow(narrow[0].rect.w), 3, 'too narrow a canvas: it keeps its three a row');
});

test('the Map\'s chips are one a bucket, so they add up to All: Parked its own, a stopped agent with an ask not You too (N-U2)', () => {
  const buckets = ['you', 'you', 'stopped', 'stopped', 'working', 'waiting', 'idle', 'parked', 'parked', 'parked'];
  const chips = u.mapChips(buckets, 'all').filter(c => !c.off);
  assert.deepStrictEqual(chips.map(c => [c.id, c.n]), [['you', 2], ['stopped', 2], ['agents', 1], ['blocked', 1], ['idle', 1], ['parked', 3]]);
  assert.strictEqual(chips.reduce((n, c) => n + c.n, 0), buckets.length, 'they sum to All');
  assert.ok(!chips.some(c => c.id === 'all'), 'and there is no All chip: the All tab counts them (N-U3)');
  assert.ok(chips.every(c => !c.on), 'none on');
  assert.deepStrictEqual(u.mapChips(['idle'], 'parked').filter(c => !c.off).map(c => [c.id, c.n, c.on]), [['idle', 1, false], ['parked', 0, true]], 'a bucket with none stands off, but the one on stays at none');
  assert.deepStrictEqual(buckets.filter(b => u.keepsMap('parked', b)), ['parked', 'parked', 'parked'], 'a chip keeps its bucket alone');
  assert.strictEqual(buckets.filter(b => u.keepsMap('idle', b)).length, 1, 'Idle keeps no parked one');
  assert.strictEqual(buckets.filter(b => u.keepsMap('all', b)).length, buckets.length, 'none on keeps every one');
  assert.strictEqual(u.mapChipOf('unknown'), 'idle', 'a bucket it does not know is Idle');
  const rest = u.mapChips(['parked', 'quiet', 'quiet', 'idle'], 'all').filter(c => !c.off);
  assert.deepStrictEqual(rest.map(c => [c.id, c.n]), [['idle', 1], ['parked', 1], ['quiet', 2]], 'Parked and Quiet a chip each');
  assert.strictEqual(rest.reduce((n, c) => n + c.n, 0), 4, 'still adding up to All');
  assert.deepStrictEqual(u.chipCounts(['you', 'done', 'parked', 'quiet', 'quiet']), { you: 1, done: 1, parked: 1, quiet: 2 }, 'Done a chip of its own');
  const five = u.mapChips(['you', 'done', 'parked', 'quiet', 'quiet'], '');
  assert.deepStrictEqual([five.some(c => c.name === 'All'), five.reduce((n, c) => n + c.n, 0)], [false, 5]);
});

test('areas too wide side by side for the canvas take fewer tiles a row, then go under the biggest, never past the right edge', () => {
  const inside = (rects, width) => rects.every(r => r.x + r.w <= width - 20);
  const at1280 = u.mapLayout([{ id: 'u', n: 28 }, { id: 'p', n: 7 }], { columns: 2, width: 1186 }).map(r => r.rect);
  assert.ok(inside(at1280, 1186), '1280: not 152px off the edge (N-R8)');
  assert.deepStrictEqual(at1280.map(r => u.mapPerRow(r.w)), [3, 2], 'Parked two a row beside a three-a-row Ungrouped');
  assert.strictEqual(at1280[1].y, at1280[0].y, 'side by side, both in view');
  const narrow = u.mapLayout([{ id: 'u', n: 28 }, { id: 'p', n: 7 }], { columns: 2, width: 900 }).map(r => r.rect);
  assert.ok(inside(narrow, 900), 'narrower: inside still');
  assert.deepStrictEqual([narrow[1].x === narrow[0].x, narrow[1].y > narrow[0].y + narrow[0].h], [true, true], 'with no room for even one a row beside it, Parked goes under');
  const three = u.mapLayout([{ id: 'u', n: 20 }, { id: 'a', n: 4 }, { id: 'b', n: 4 }], { columns: 3, width: 1500 }).map(r => r.rect);
  assert.ok(inside(three, 1500), 'three areas: inside');
  const wide = u.mapLayout([{ id: 'u', n: 28 }, { id: 'p', n: 7 }], { columns: 3, width: 2486 }).map(r => r.rect);
  assert.strictEqual(u.mapPerRow(wide[1].w), 3, '2560: Parked keeps three a row');
});

test('listedCards: every listed workspace once, hidden and archived out; one with no card gets one made from it (M2)', () => {
  const got = u.listedCards([{ path: '/a' }, { path: '/b', hidden: true }, { path: '/c', archived: true }, { path: '/d', kind: 'review-request', key: 'acme/app#12', title: 'Fix the cache' }]);
  assert.deepStrictEqual(got.map(c => c.path), ['/a', '/d']);
  assert.deepStrictEqual([got[1].kind, got[1].name, got[1].ask], ['review', 'acme/app#12', 'Fix the cache']);
});
