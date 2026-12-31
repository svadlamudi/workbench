// Tests for web/shellutil.js, the shell's states, initials, stepper, next line, marks and inventory.
const test = require('node:test');
const assert = require('node:assert');
const u = require('../web/shellutil.js');

const NOW = Date.parse('2026-12-01T12:00:00Z');
const DAY = 86400000;
const card = (path, over = {}) => ({ path, key: path.split('/').pop(), name: path.split('/').pop(), kind: 'ticket', status: '', lane: '', prs: { n: 0, merged: 0 }, activity: NOW - 60000, tab: true, ...over });
const ask = (workspace, over = {}) => ({ id: 'a' + Math.random(), workspace, kind: 'question', title: 'Pick one', since: '2026-12-01T10:00:00Z', state: 'open', ...over });

test('stateOf follows the rules in order', () => {
  const cases = [
    [card('/s/A', { status: 'working' }), [], { stopped: true }, 'fail'],
    [card('/s/A'), [], { dead: true, exitCode: 2 }, 'fail'],
    [card('/s/A'), [ask('/s/A')], { blocked: true }, 'waitYou'],
    [card('/s/A', { status: 'working' }), [ask('/s/A')], {}, 'you'],
    [card('/s/A', { status: 'starting' }), [], {}, 'work'],
    [card('/s/A', { status: 'turn' }), [], {}, 'you'],
    [card('/s/A', { status: 'waiting' }), [], {}, 'you'],
    [card('/s/A'), [], { waitingOn: 'review' }, 'wait'],
    [card('/s/A', { lane: 'merged' }), [], {}, 'done'],
    [card('/s/A', { prs: { n: 2, merged: 2 } }), [], {}, 'done'],
    [card('/s/A'), [], { approved: true }, 'done'],
    [card('/s/A', { status: 'idle' }), [], {}, 'idle'],
    [card('/s/A'), [ask('/s/A', { state: 'answered' })], {}, 'idle'],
  ];
  for (const [c, asks, extra, want] of cases) assert.strictEqual(u.stateOf(c, asks, extra), want, JSON.stringify({ c: c.status, extra, want }));
});

test('initials take digits, word initials and resolve clashes', () => {
  const m = u.initials([
    { path: '/a', key: 'PROJ-145' }, { path: '/b', key: 'nt-qa-on-staging' }, { path: '/c', key: 'nt-old-spike' },
    { path: '/d', key: 'PROJ-1050-stack' }, { path: '/e', key: 'PROJ-2104' }, { path: '/f', key: 'ACME-3104' },
    { path: '/g', key: 'PROJ-12' },
  ]);
  assert.strictEqual(m.get('/a'), '145');
  assert.strictEqual(m.get('/b'), 'QA');
  assert.strictEqual(m.get('/c'), 'OS');
  assert.strictEqual(m.get('/d'), '050');
  assert.strictEqual(m.get('/e'), '2104');
  assert.strictEqual(m.get('/f'), '3104');
  assert.strictEqual(m.get('/g'), '12');
  const same = u.initials([{ path: '/x', key: 'PROJ-1104' }, { path: '/y', key: 'ACME-1104' }]);
  assert.deepStrictEqual([same.get('/x'), same.get('/y')], ['1104', '1104a']);
});

test('shortName uses short, else the first word that is not My', () => {
  assert.strictEqual(u.shortName({ name: 'My tickets' }), 'TICKETS');
  assert.strictEqual(u.shortName({ name: 'Investigations' }), 'INVESTI');
  assert.strictEqual(u.shortName({ name: 'Investigations', short: 'inv' }), 'INV');
  assert.strictEqual(u.shortName({ name: '' }), '');
});

test('stageOf maps each ledger status to its step', () => {
  const cur = (t, x) => u.stageOf(t, x).cur;
  assert.strictEqual(cur({ status: 'research' }), 'research');
  assert.strictEqual(cur({ status: 'todo' }), 'research');
  assert.strictEqual(cur({ status: 'research', next: 'gate:plan' }), 'plan');
  assert.strictEqual(cur({ status: 'implementing' }, { planOpen: true }), 'plan');
  assert.strictEqual(cur({ status: 'implementing' }), 'implement');
  assert.strictEqual(cur({ status: 'verifying' }), 'qa');
  assert.strictEqual(cur({ status: 'awaiting-review' }), 'review');
  assert.strictEqual(cur({ status: 'in-review' }), 'review');
  assert.strictEqual(cur({ status: 'in-review', repos: [{ name: 'api', pr: { url: 'https://github.com/acme/api/pull/41' } }] }), 'ship');
  assert.strictEqual(cur({ status: 'pr-open' }), 'ship');
  const merged = u.stageOf({ status: 'merged' });
  assert.ok(merged.steps.every(s => s.done && !s.cur));
  const qa = u.stageOf({ status: 'verifying' }, { notes: { qa: 'run 3' } });
  assert.deepStrictEqual(qa.steps.map(s => s.done), [true, true, true, false, false, false]);
  assert.strictEqual(qa.steps[3].note, 'run 3');
  assert.strictEqual(u.stageOf({}, { review: true, cur: 'publish' }).steps.find(s => s.cur).label, 'Submit');
  assert.match(u.stepperHTML(qa), /data-cur>QA · run 3</);
});

test('nextOf names the actor', () => {
  assert.deepStrictEqual(u.nextOf({ state: 'you', asks: [ask('/a', { title: 'decide R-04' })] }), { actor: 'you', text: 'You: decide R-04' });
  assert.strictEqual(u.nextOf({ state: 'work', status: 'running tests' }).actor, 'agent');
  assert.strictEqual(u.nextOf({ state: 'wait' }).actor, 'others');
  assert.strictEqual(u.nextOf({ state: 'fail' }).actor, 'stopped');
  assert.strictEqual(u.nextOf({ state: 'idle' }).actor, 'none');
  assert.deepStrictEqual(u.nextOf({ next: { actor: 'agent', text: 'Agent: QA' } }), { actor: 'agent', text: 'Agent: QA' });
  assert.match(u.nextHTML({ actor: 'you', text: 'You: go' }), /data-actor="you">Next: You: go</);
  assert.strictEqual(u.nextHTML({ actor: 'none', text: '' }), '');
});

test('HTML builders escape and mark state', () => {
  assert.match(u.dotHTML('work'), /data-st="work"/);
  assert.match(u.dotHTML('bogus'), /data-st="idle"/);
  const av = u.avatarHTML({ path: '/a', key: '<x>', initials: '145', state: 'done', askCount: 2 }, { sel: true });
  assert.match(av, /data-cur="true"/);
  assert.ok(!/aria-selected|aria-current/.test(av), 'a bare avatar carries no ARIA state; the rail gives its own aria-current');
  assert.ok(!u.avatarHTML({ path: '/a' }).includes('data-cur'));
  assert.match(av, /av-badge">2</);
  assert.match(av, /av-done/);
  assert.ok(!av.includes('<x>'));
  assert.strictEqual(u.badgeHTML(0), '');
});

test('a small avatar keeps two letters and is its ring alone for a longer label or a done tick', () => {
  const cls = (it, size) => /class="(av[^"]*)"/.exec(u.avatarHTML({ path: '/a', ...it }, { size }))[1];
  const cases = [
    [{ initials: 'TU', state: 'you' }, 20, 'av'], [{ initials: '15', state: 'work' }, 20, 'av'], [{ initials: '1125', state: 'idle' }, 20, 'av av-s'],
    [{ initials: '12', state: 'done' }, 20, 'av av-s'], [{ initials: '1125', state: 'idle' }, 24, 'av'], [{ initials: '1125', state: 'idle' }, 30, 'av'],
  ];
  for (const [it, size, want] of cases) assert.strictEqual(cls(it, size), want, `${it.initials} ${it.state} at ${size}px`);
});

test('sortAsks puts a blocking dev-env lock first, then oldest', () => {
  const asks = [ask('/a', { id: 'new', since: '2026-12-01T11:00:00Z' }), ask('/b', { id: 'old', since: '2026-12-01T08:00:00Z' }), ask('/c', { id: 'lock', kind: 'devenv', holdsOthers: 2, since: '2026-12-01T11:30:00Z' })];
  assert.deepStrictEqual(u.sortAsks(asks).map(a => a.id), ['lock', 'old', 'new']);
  const ended = [ask('/a', { id: 'turn', kind: 'turn', message: 'Done.', since: '2026-12-01T08:00:00Z' }), ask('/a', { id: 'question', since: '2026-12-01T11:00:00Z' })];
  assert.deepStrictEqual(u.sortAsks(ended).map(a => a.id), ['question', 'turn'], 'a turn that merely ended comes after a real ask, however old');
});

test('prefs schema validates and migrates nav', () => {
  assert.strictEqual(u.prefValue('ui.textSize', '14'), 14);
  assert.strictEqual(u.prefValue('ui.textSize', 30), 13);
  assert.strictEqual(u.prefValue('ws.nav', 'bogus'), 'tree');
  assert.strictEqual(u.prefValue('unknown.key', 'x'), 'x');
  assert.deepStrictEqual(u.migrateNav({}), { nav: 'tree', navShut: true });
  assert.deepStrictEqual(u.migrateNav({ nav: 'tabs', navShut: false }), { nav: 'tabs', navShut: false });
});

test('inventoryOf: counts agree, parked folds, hidden marks, plain projects only while open', () => {
  const cards = [
    card('/s/PROJ-12'), card('/s/PROJ-13', { status: 'working' }),
    card('/s/PROJ-14', { lane: 'parked' }), card('/s/nt-old', { kind: 'nt', activity: NOW - 9 * DAY }),
    card('/s/api', { kind: 'project', tab: false }), card('/s/web', { kind: 'project', tab: true }),
  ];
  const asks = [ask('/s/PROJ-12'), ask('/s/PROJ-12', { since: '2026-12-01T09:00:00Z' }), ask('/s/PROJ-13'), ask('', { kind: 'inbox' }), ask('/s/PROJ-14', { state: 'obsolete' })];
  const inv = u.inventoryOf(cards, asks, [], new Set(['/s/PROJ-13']), { now: NOW });
  const by = p => inv.items.find(i => i.path === p);
  assert.deepStrictEqual(inv.items.map(i => i.path), ['/s/PROJ-12', '/s/PROJ-13', '/s/PROJ-14', '/s/nt-old', '/s/web']);
  assert.strictEqual(inv.items.reduce((n, i) => n + i.askCount, 0) + inv.loose.length, inv.askCount);
  assert.strictEqual(inv.askCount, 4);
  assert.strictEqual(by('/s/PROJ-12').askCount, 2);
  assert.strictEqual(by('/s/PROJ-12').asks[0].since, '2026-12-01T09:00:00Z');
  assert.strictEqual(by('/s/PROJ-12').state, 'you');
  assert.strictEqual(by('/s/PROJ-13').hidden, true);
  assert.strictEqual(by('/s/PROJ-14').parked, true);
  assert.strictEqual(by('/s/nt-old').parked, true);
  assert.strictEqual(by('/s/PROJ-12').parked, false);
  assert.strictEqual(by('/s/PROJ-12').initials, '12');
  assert.strictEqual(by('/s/PROJ-12').next.actor, 'you');
});

test('nextHTML leaves out a Next that only repeats the primary button', () => {
  assert.equal(u.nextHTML({ text: 'You: Review hand-off', actor: 'you' }, 'Review hand-off'), '');
  assert.equal(u.nextHTML({ text: 'Next: review the hand-off', actor: 'you' }, 'Review the hand-off'), '');
  assert.match(u.nextHTML({ text: 'Agent: writing retry.go', actor: 'agent' }, ''), /Next: Agent: writing retry\.go/);
  assert.match(u.nextHTML({ text: '3 drafts not published', actor: 'you' }, 'Publish review'), /3 drafts not published/);
});

test('pageName: a top tab\'s name, a workspace\'s key, else its project\'s; titleOf and mainOf', () => {
  const cases = [
    [{ view: 'home' }, 'Home'], [{ view: 'board' }, 'Board'], [{ view: 'reviews' }, 'Review board'], [{ view: 'envs' }, 'Environments'], [{ view: 'stats' }, 'Stats'],
    [{ view: 'settings' }, 'Settings'], [{ view: 'today' }, 'Today'], [{ view: 'map' }, 'Workspace map'],
    [{ view: 'review-request', label: 'Review request' }, 'Review request'],
    [{ view: 'ws', ws: { key: 'KEY-1', path: '/x/KEY-1' } }, 'KEY-1'], [{ view: 'ws', project: { name: 'app' } }, 'app'], [{ view: 'ws' }, ''], [{}, ''],
  ];
  for (const [arg, want] of cases) assert.strictEqual(u.pageName(arg), want, JSON.stringify(arg));
  assert.deepStrictEqual(['Home', ''].map(u.titleOf), ['Home – Workbench', 'Workbench']);
  assert.deepStrictEqual([u.mainOf('home'), u.mainOf('board', true), u.mainOf('reviews', true), u.mainOf('settings'), u.mainOf('ws'), u.mainOf('map'), u.mainOf('')], ['tabview', 'dash', 'dash', 'tabview', 'center', 'overview', 'center']);
});

test('popAt: its side when it fits, else the other, else above or below (beside), else the most room; inside the window', () => {
  const box = (left, top, w = 40, h = 24) => ({ left, top, right: left + w, bottom: top + h });
  const cases = [
    // [what, control, popover w × h, side, window, want]
    ['right with room', box(2, 300), [200, 40], 'right', [360, 800], { side: 'right', x: 50, y: 300 }],
    ['left with room', box(318, 300), [200, 40], 'left', [360, 800], { side: 'left', x: 110, y: 300 }],
    ['right at the right edge: left', box(318, 300), [200, 40], 'right', [360, 800], { side: 'left', x: 110, y: 300 }],
    ['left at the left edge: right', box(2, 300), [200, 40], 'left', [360, 800], { side: 'right', x: 50, y: 300 }],
    ['right with no room either side: below, kept inside', box(160, 300), [352, 40], 'right', [360, 800], { side: 'bottom', x: 4, y: 330 }],
    ['left with no room either side, at the foot: above', box(160, 774), [352, 40], 'left', [360, 800], { side: 'top', x: 4, y: 728 }],
    ['bottom at the foot: above', box(160, 774), [200, 40], 'bottom', [360, 800], { side: 'top', x: 156, y: 728 }],
    ['top at the top edge: below', box(160, 2), [200, 40], 'top', [360, 800], { side: 'bottom', x: 156, y: 32 }],
    ['bottom too tall above and below: beside, on the right', box(2, 380), [200, 760], 'bottom', [360, 800], { side: 'right', x: 50, y: 36 }],
    ['beside, near the foot: kept inside along the edge', box(2, 774), [200, 100], 'right', [360, 800], { side: 'right', x: 50, y: 696 }],
    ['nowhere fits: the side with the most room (beside, its own first on a tie), inside', box(160, 380), [352, 760], 'right', [360, 800], { side: 'right', x: 4, y: 36 }],
    ['nowhere fits, below the least short: below, inside', box(160, 100), [352, 760], 'right', [360, 800], { side: 'bottom', x: 4, y: 36 }],
    ['an unknown side reads as bottom', box(160, 300), [100, 40], 'under', [360, 800], { side: 'bottom', x: 160, y: 330 }],
  ];
  for (const [what, r, [w, h], side, [vw, vh], want] of cases) assert.deepStrictEqual(u.popAt(r, w, h, side, vw, vh), want, what);
});
