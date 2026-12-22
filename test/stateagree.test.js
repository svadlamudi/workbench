// Tests that every surface says a workspace's state by one function (N-15): the counts of Home's bar,
// ⌥Tab's line, the Tree's chips and the Map's chips all come from homeutil.placesOf, and the Board's
// dock words a workspace that is yours as the Tree, the header and ⌘J do (wsjumputil.stateWord).
const test = require('node:test');
const assert = require('node:assert');
const H = require('../web/homeutil.js');
const O = require('../web/overviewutil.js');
const D = require('../web/dashutil.js');
const J = require('../web/wsjumputil.js');

const NOW = Date.parse('2026-12-10T12:00:00Z');
const iso = ago => new Date(NOW - ago).toISOString();
const step = (word, actor, tone) => ({ word, actor, tone, count: 0, next: '', primary: '' });
const ask = (id, path, kind = 'question', source = 'asks') => ({ id, workspace: path, key: '', kind, source, title: id, since: iso(3600000), state: 'open' });
const ws = (key, over = {}) => ({ path: '/s/' + key, key, name: key, state: 'idle', kind: 'ticket', asks: [], askCount: 0, since: iso(60000), status: '', step: step('Idle', 'none', 'idle'), ...over });
const asking = (it, ...asks) => ({ ...it, asks, askCount: asks.length });

const TURN = ask('t', '/s/T-1', 'turn', 'derived'), DECIDE = ask('d', '/s/T-2', 'decision'), REVIEWED = ask('r', '/s/R-1', 'review'), HIDDEN = ask('h', '/s/T-9', 'question'), LOOSE = ask('l', '', 'question');
const ITEMS = [
  asking(ws('T-1', { step: step('Reply', 'you', 'you') }), TURN),
  asking(ws('T-2', { step: step('Decide', 'you', 'you') }), DECIDE),
  ws('T-3', { step: step('Stopped', 'none', 'fail') }),
  ws('T-4', { step: step('Working', 'agent', 'work'), agentWorking: true }),
  ws('T-5', { step: step('Watching', 'others', 'wait') }),
  ws('T-6'), ws('T-7'),
  ws('T-8', { step: step('Done', 'none', 'done') }),
  ws('T-10', { parked: true }),
  asking(ws('T-9', { hidden: true }), HIDDEN),
  ws('main', { kind: 'review', card: { kind: 'main' } }),
  asking(ws('R-1', { kind: 'review', card: { kind: 'review' }, step: step('Review', 'you', 'you') }), REVIEWED),
  ws('R-2', { kind: 'review', card: { kind: 'review' } }),
  ws('P-1', { kind: 'project' }),
];
const ASKS = [TURN, DECIDE, REVIEWED, HIDDEN, LOOSE];

// each surface's numbers by Home's segment ids (Parked and Quiet as one)
const SEG_OF_CHIP = { you: 'you', stopped: 'stopped', agents: 'agent', blocked: 'others', idle: 'idle', done: 'done', parked: 'parked', quiet: 'parked' };
const bySegment = chips => {
  const n = Object.fromEntries(H.STATES.map(s => [s, 0]));
  for (const c of chips) if (SEG_OF_CHIP[c.id]) n[SEG_OF_CHIP[c.id]] += c.n;
  return n;
};
const cardsOf = items => O.listedCards(items);

test('Home, ⌥Tab, the Tree and the Map count the workspaces by state alike, by the one count (N-15)', () => {
  const at = H.placesOf(ITEMS, ASKS, { now: NOW }), cards = cardsOf(ITEMS);
  const home = Object.fromEntries(H.summary(ITEMS, ASKS, { now: NOW }).segments.map(s => [s.id, s.n]));
  const placeOf = () => 'idle';
  const tree = bySegment(O.treeChips(...(c => [c.counts, 'all', { loose: c.loose, reviews: O.scopeCounts(cards).reviews }])(O.countedChips(at, cards, { scope: 'all', placeOf }))));
  const map = bySegment(O.treeChips(...(c => [c.counts, 'all', { loose: c.loose, withReviews: false }])(O.countedChips(at, cards, { scope: 'all', placeOf }))));
  // the main folder, the review space nothing asks of and the project are in none; the review space
  // and the hidden workspace that ask you, and the ask of no workspace, are under You
  assert.deepStrictEqual(home, { stopped: 1, you: 5, agent: 1, others: 1, idle: 2, done: 1, parked: 1 });
  for (const [name, n] of [['the Tree', tree], ['the Map', map]]) assert.deepStrictEqual(n, home, `${name} says Home's numbers`);
  assert.strictEqual(H.summary(ITEMS, ASKS, { now: NOW }).line, `${home.you} need you · ${home.stopped} stopped · ${home.agent} working`, '⌥Tab\'s line');
  assert.deepStrictEqual(['/s/main', '/s/R-2', '/s/P-1'].map(p => O.countedPlace(at, { path: p }, 'all', placeOf)), ['', '', ''], 'counted nowhere, so no chip keeps them');
  assert.deepStrictEqual(['idle', 'you', 'all'].map(chip => cards.filter(c => O.keepsMap(chip, O.countedPlace(at, c, 'all', placeOf))).map(c => c.key)),
    [['T-6', 'T-7'], ['T-1', 'T-2', 'R-1'], cards.map(c => c.key)], 'a chip keeps what it counts; none on keeps every one');
});

test('the Board\'s dock words a workspace that is yours as the Tree, the header and ⌘J do (N-15)', () => {
  for (const [why, item, lead, mark, want] of [
    ['a turn that ended', ITEMS[0], 'turn', 'turn', 'Your turn'],
    ['a turn that ended, its session marked waiting', ITEMS[0], 'waiting', 'waiting', 'Your turn'],
    ['a session waiting at its prompt', asking(ws('T-11', { step: step('Reply', 'you', 'you') }), ask('w', '/s/T-11', 'waiting', 'derived')), 'waiting', 'waiting', 'Your turn'],
    ['a decision', ITEMS[1], 'turn', 'turn', 'Asks you'],
    ['a decision behind an ended turn', asking(ws('T-12', { step: step('Decide', 'you', 'you') }), ask('d2', '/s/T-12', 'decision'), ask('t2', '/s/T-12', 'turn', 'derived')), 'turn', 'turn', 'Asks you'],
    ['a session waiting on you with no ask yet', ws('T-13', { step: step('Reply', 'you', 'you') }), 'waiting', 'waiting', 'Asks you'],
  ]) {
    const edge = D.edgeState(H.stateOf(item, NOW), lead, D.asksYou(item, lead)), dock = D.dockState({ edge, mark: D.markState(mark, edge) });
    const tree = J.stateWord(item).word;
    assert.strictEqual(dock.word, want, why);
    if (item.asks.length) assert.strictEqual(dock.word === J.TURN_WORD, tree === J.TURN_WORD, `${why}: the Board and the Tree (${tree})`);
  }
});
