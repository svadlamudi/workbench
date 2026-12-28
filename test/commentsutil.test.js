// Tests for web/commentsutil.js, the pure helpers of the Comments pane: drafts triaged by their
// fields or, for old drafts, by their prefixes; counts with left out and edited apart; J / K order;
// the footer's words; the strip badge; the Slack copy. Run with: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const u = require('../web/commentsutil.js');

const draft = (id, extra = {}) => ({ id, file: 'api/store.go', side: 'new', start: 7, end: 7, body: `comment ${id}`, status: 'draft', round: 0, ...extra });

const REVIEW = [
  draft('a', { triage: 'you', severity: 'blocking', reason: 'product call', body: 'Refused sign-in reads failed' }),
  draft('b', { author: 'reviewer', body: 'bot: Blocking\n\n#### Perceived Problem\nBelieve the retry never stops.', file: 'api/backoff.go', start: 12 }),
  draft('c', { severity: 'point', file: 'web/app.js', start: 3 }),
  draft('d', { author: 'reviewer', body: 'bot nit: name it maxTries', out: true }),
  draft('e', { author: 'reviewer', body: 'bot Q: why not a ticker?', original: 'bot Q: ticker?', file: 'api/a.go' }),
  { id: 'f', kind: 'doc', doc: { role: 'plan', name: 'PROJ-12-plan.md', heading: 'Rollout' }, body: 'Note the flag-removal ticket', status: 'draft', round: 0, triage: 'agent' },
  draft('g', { status: 'submitted', round: 2 }),
  draft('h', { status: 'resolved' }),
];

test('drafts group by triage, falling back to the prefix of an old draft', () => {
  const gs = u.groups(REVIEW);
  assert.deepStrictEqual(gs.map(g => [g.id, g.items.map(c => c.id)]), [['you', ['e', 'b', 'a']], ['agent', ['f', 'c']], ['fyi', ['d']]]);
  assert.deepStrictEqual(gs.map(u.groupTitle), ['Needs you · 3 (your decisions)', 'Straightforward · 2', 'FYI · 1']);
  assert.deepStrictEqual(['b', 'd', 'e', 'c'].map(id => u.severityOf(REVIEW.find(c => c.id === id))), ['blocking', 'nit', 'question', 'point']);
});

test('counts keep left out and edited apart, and the footer words them', () => {
  const n = u.counts(REVIEW);
  assert.deepStrictEqual(n, { total: 6, kept: 0, in: 5, out: 1, edited: 1, you: 3, outdated: 0, publishable: 5 });
  const moved = u.counts([...REVIEW, draft('z', { status: 'outdated' })]);
  assert.deepStrictEqual([moved.in, moved.outdated, moved.publishable, u.footer(moved, { reviewer: true }).detail], [6, 1, 5, '6 in · 1 left out · 1 edited by you · 1 outdated, not published until moved']);
  assert.deepStrictEqual(u.footer(n), { total: '6 drafts', detail: '5 in · 1 left out · 1 edited by you', where: 'goes to the agent only · nothing reaches GitHub' });
  assert.strictEqual(u.footer(n, { reviewer: true }).where, 'drafts stay yours');
  assert.deepStrictEqual(u.badge(REVIEW), { n: 6, you: true, tip: '6 drafts · 3 need you' });
  assert.strictEqual(u.badge([draft('x', { status: 'resolved' })]), null);
});

test('J / K step through the drafts in the pane\'s order, wrapping', () => {
  assert.deepStrictEqual(u.order(REVIEW).map(c => c.id), ['e', 'b', 'a', 'f', 'c', 'd']);
  assert.strictEqual(u.step(REVIEW, 'a', 1), 'f');
  assert.strictEqual(u.step(REVIEW, 'e', -1), 'd');
  assert.strictEqual(u.step(REVIEW, '', 1), 'e');
  assert.deepStrictEqual(u.positionOf(REVIEW, 'a'), { k: 3, n: 6 });
  assert.strictEqual(u.positionOf(REVIEW, 'g'), null);
});

test('places and summaries are short: prefix and headings left out', () => {
  const at = id => REVIEW.find(c => c.id === id);
  assert.deepStrictEqual(['a', 'b', 'f'].map(id => u.placeOf(at(id))), ['store.go:7', 'backoff.go:12', 'plan § Rollout']);
  assert.strictEqual(u.placeOf({ kind: 'media', media: { name: 'qa-2/approved.png' } }), 'approved.png');
  assert.deepStrictEqual(['b', 'd', 'e'].map(id => u.summaryOf(at(id))), ['Believe the retry never stops.', 'name it maxTries', 'why not a ticker?']);
  assert.deepStrictEqual([u.summaryOf({ body: 'Blocking: the retry never stops' }), u.severityOf({ body: 'Blocking: x' })], ['the retry never stops', 'blocking']);
});

test('chatText lists the drafts under a title', () => {
  assert.strictEqual(u.chatText([REVIEW[0], REVIEW[2]], { title: 'Moved after a force-push' }), 'Moved after a force-push\n• `store.go:7` Refused sign-in reads failed\n• `app.js:3` comment c');
});

test('the round controls name their consequence', () => {
  assert.strictEqual(u.sendLabel(10, 6), 'Send round 10 to agent · 6');
  assert.strictEqual(u.sendConsequence(10, 1), 'Sends 1 comment to the agent as round 10; nothing reaches GitHub');
  const st = { rounds: [{ n: 3, delivered: 'typed' }, { n: 4, queuedAt: '2026-01-02T04:20:00Z', comments: ['a', 'c', 'zz'] }] };
  assert.deepStrictEqual(u.queuedRounds(st).map(r => r.n), [4]);
  assert.strictEqual(u.queuedTitle(u.queuedRounds(st)[0], REVIEW), 'Round 4 · queued · 2');
});

test('drafts a push left without their lines group first, as Outdated', () => {
  const gs = u.groups([...REVIEW, draft('o', { status: 'outdated', triage: 'you' })]);
  assert.deepStrictEqual(gs.map(g => [u.groupTitle(g), g.items.map(c => c.id)])[0], ['Outdated · 1 (pushed after you drafted)', ['o']]);
  assert.deepStrictEqual(gs[1].items.map(c => c.id), ['e', 'b', 'a']);
});

test('once a review was published, the drafts left out are Not published: kept, last, never pending', () => {
  const posted = { id: 'p', status: 'resolved', github: 'https://github.com/acme/api/pull/308#pullrequestreview-1', body: 'Posted' };
  const comments = [...REVIEW, posted];
  const gs = u.groups(comments), kept = gs[gs.length - 1];
  assert.deepStrictEqual([kept.id, kept.label, kept.items.length], ['kept', 'Not published', 1]);
  assert.ok(gs.slice(0, -1).every(g => g.items.every(c => !c.out)), 'no left-out draft stays in a triage group');
  const n = u.counts(comments);
  assert.deepStrictEqual([n.total, n.kept, n.in, n.publishable], [6, 1, 5, 5]);
  assert.strictEqual(u.footer(n, { reviewer: true }).detail, '5 in · 0 left out · 1 not published · 1 edited by you');
  assert.deepStrictEqual(u.badge(comments), { n: 5, you: true, tip: '5 drafts · 3 need you · 1 not published' });
  assert.strictEqual(u.badge([posted, { id: 'k', status: 'draft', out: true, body: 'nit: later' }]), null, 'only kept drafts left: nothing pending');
  assert.deepStrictEqual(u.groups(REVIEW).map(g => g.id).includes('kept'), false, 'before any publish a left-out draft stays in its group');
});

test('a draft\'s tick and triage read for who reviews', () => {
  assert.strictEqual(u.tickTip(true, { reviewer: true }), 'Publishes: click to leave it out');
  assert.strictEqual(u.tickTip(false, { reviewer: true }), 'Left out: click to publish it');
  assert.strictEqual(u.tickTip(false, { reviewer: true, kept: true }), 'Not published: click to include it in the next publish');
  assert.strictEqual(u.tickTip(true), 'In the round: click to leave it out');
  const point = { id: 'a', status: 'draft', body: 'Extract this.' };
  assert.strictEqual(u.triageWord(point, { reviewer: true }), 'straightforward');
  assert.strictEqual(u.triageWord(point), 'for the agent');
  assert.deepStrictEqual(u.moveTargets(point).map(t => t.label), ['Move to Needs you', 'Move to FYI']);
});

test('a draft\'s chip never repeats its severity', () => {
  assert.strictEqual(u.triageChip({ status: 'draft', severity: 'question', triage: 'you', reason: 'question' }, { reviewer: true }), 'your decision');
  assert.strictEqual(u.triageChip({ status: 'draft', severity: 'blocking', triage: 'you', reason: 'product call' }, { reviewer: true }), 'product call');
  assert.strictEqual(u.triageChip({ status: 'draft', severity: 'point', triage: 'agent' }, { reviewer: true }), 'straightforward');
});

// ---- Drafts | Open | Resolved, a fold per round (D42)

const TABBED = {
  round: 3,
  comments: [
    { id: 'a', status: 'resolved', round: 1, resolution: { did: 'fixed it' } }, { id: 'b', status: 'resolved', round: 1, resolution: { did: 'no', declined: true } },
    { id: 'c', status: 'submitted', round: 1, resolution: { did: 'why?' } }, { id: 'd', status: 'submitted', round: 1 },
    { id: 'e', status: 'submitted', round: 2 }, { id: 'f', status: 'submitted', round: 2 }, draft('g'),
  ],
  rounds: [{ n: 1, comments: ['a', 'b', 'c', 'd'], delivered: 'typed' }, { n: 2, comments: ['e', 'f'], delivered: 'typed' }],
};

test('three tabs with their counts, a fold per round in each, newest first', () => {
  const m = u.tabsModel(TABBED, {});
  assert.deepStrictEqual(m.tabs, [{ id: 'drafts', label: 'Drafts', count: 1 }, { id: 'open', label: 'Open', count: 4 }, { id: 'resolved', label: 'Resolved', count: 2 }]);
  const folds = tab => m.folds[tab].map(f => [f.id, f.kind, f.label, f.items.map(c => c.id), f.moved || 0, !!f.dim]);
  assert.deepStrictEqual(folds('drafts'), [['d', 'drafting', 'Round 3', ['g'], 0, false]]);
  assert.deepStrictEqual(folds('open'), [['r2', 'round', 'Round 2', ['e', 'f'], 0, false], ['r1', 'round', 'Round 1', ['c', 'd'], 2, true]], 'an older round is dimmed and says what moved to Resolved');
  assert.deepStrictEqual(folds('resolved'), [['r1', 'round', 'Round 1', ['a', 'b'], 0, false]]);
  assert.strictEqual(u.firstTab(m), 'drafts');
  assert.strictEqual(u.firstTab(u.tabsModel({ ...TABBED, comments: TABBED.comments.slice(0, 6) }, {})), 'open');
});

test('a comment\'s life: its tab, its glyph, its one word', () => {
  const m = u.tabsModel(TABBED, {});
  assert.deepStrictEqual(TABBED.comments.map(c => { const l = m.life(c); return [l.tab, l.st, l.word, l.tone]; }),
    [['resolved', 'ok', 'fixed', ''], ['resolved', 'skip', 'skipped', ''], ['open', 'you', 'answered', 'you'], ['open', 'open', '', ''], ['open', 'open', '', ''], ['open', 'open', '', ''], ['drafts', 'draft', '', '']]);
});

test('a fold stays as it was left, else an older round starts folded', () => {
  assert.deepStrictEqual([u.foldOpen({ id: 'r1' }, {}), u.foldOpen({ id: 'r1', dim: true }, {}), u.foldOpen({ id: 'r1', dim: true }, { r1: true }), u.foldOpen({ id: 'r1' }, { r1: false })], [true, false, true, false]);
});

test('the row\'s ⋯ and its keys are one list: a key acts only where the menu has it', () => {
  const m = u.tabsModel(TABBED, {}), g = TABBED.comments[6], c = TABBED.comments[2];
  assert.deepStrictEqual(u.rowMenu(g, m.life(g)).map(x => (x === '-' ? x : [x.id, x.label, x.key])),
    [['show', 'Show in editor', 'O'], ['edit', 'Edit', 'E'], ['out', 'Leave out', 'Space'], '-', ['copy', 'Copy link', ''], ['discard', 'Discard', '⌫']]);
  // w127e: a sent comment's Leave out and Discard keep their place, off, why their second line; their keys do nothing
  assert.deepStrictEqual(u.rowMenu(c, m.life(c)).map(x => (x === '-' ? x : x.why ? [x.id, x.why] : x.id)),
    ['show', 'reply', 'resolve', ['out', 'Sent with round 1: only a draft is left out'], '-', 'copy', ['discard', 'Sent with round 1: Resolve it instead']]);
  assert.deepStrictEqual(['e', 'x', ' ', 'r', 'o', 'Backspace', 'm'].map(k => [u.keyAct(k, g, m.life(g)), u.keyAct(k, c, m.life(c))]),
    [['edit', ''], ['', 'resolve'], ['out', ''], ['', 'reply'], ['show', 'show'], ['discard', ''], ['', '']], 'R is Reply: no key refreshes');
});

test('one name per action on a row\'s buttons and in its menu; no button shows it in the editor (the click went there)', () => {
  const m = u.tabsModel(TABBED, {});
  for (const c of TABBED.comments) {
    const life = m.life(c), menu = new Map(u.rowMenu(c, life).filter(x => x !== '-').map(x => [x.id, x]));
    for (const a of u.rowActs(c, life)) {
      assert.notStrictEqual(a.id, 'show');
      if (menu.has(a.id)) assert.deepStrictEqual([a.label, a.key], [menu.get(a.id).label, menu.get(a.id).key], `${c.id}: ${a.id}`);
    }
  }
  const ids = id => { const c = TABBED.comments.find(x => x.id === id); return u.rowActs(c, m.life(c)).map(a => a.label); };
  assert.deepStrictEqual([ids('a'), ids('c'), ids('d'), ids('g')], [['Reopen', 'Reply', 'Leave out', 'Discard'], ['Resolve', 'Leave out', 'Discard'], ['Reply', 'Resolve', 'Leave out', 'Discard'], ['Edit', 'Leave out', 'Discard']]);
  // every action a row's menu has that is not the click itself is on the row too (A2-15)
  const done = TABBED.comments.find(x => x.id === 'a'), acts = new Set(u.rowActs(done, m.life(done)).map(a => a.id));
  assert.deepStrictEqual(u.rowMenu(done, m.life(done)).filter(x => x !== '-' && !['show', 'copy', 'link'].includes(x.id) && !acts.has(x.id)).map(x => x.id), []);
  const skipped = { id: 's', status: 'submitted', round: 1, resolution: { did: 'no', declined: true } }, life = u.lifeOf(skipped);
  assert.deepStrictEqual([u.rowActs(skipped, life).map(a => a.label), u.rowMenu(skipped, life).filter(x => x !== '-').map(x => x.label)], [['Accept', 'Ask again', 'Leave out', 'Discard'], ['Show in editor', 'Ask again', 'Accept', 'Leave out', 'Copy link', 'Discard']]);
  assert.strictEqual(u.labelOf('out', { status: 'draft', out: true }, { tab: 'drafts' }), 'Put back in');
});

test('the menu is the row\'s buttons, Show in editor and Copy link (A2-15)', () => {
  const ids = xs => xs.filter(x => x !== '-').map(x => x.id);
  // w127e: what a row's state rules out keeps its place on the row and in the menu, off (offs, the ids
  // with a why), never hidden: an outdated draft's Leave out, a sent comment's Leave out and Discard,
  // and Reopen of one posted to GitHub
  const SENT = ['out', 'discard'];
  const cases = [
    ['draft', { status: 'draft' }, ['show', 'edit', 'out', 'copy', 'discard'], ['edit', 'out', 'discard'], []],
    ['outdated draft', { status: 'outdated' }, ['show', 'move', 'edit', 'out', 'copy', 'discard'], ['move', 'edit', 'out', 'discard'], ['out']],
    ['open', { status: 'submitted', round: 1 }, ['show', 'reply', 'resolve', 'out', 'copy', 'discard'], ['reply', 'resolve', ...SENT], SENT],
    ['answered', { status: 'submitted', round: 1, resolution: { did: 'Moved it' } }, ['show', 'reply', 'resolve', 'out', 'copy', 'discard'], ['resolve', ...SENT], SENT],
    ['outdated (sent)', { status: 'outdated', round: 1 }, ['show', 'reply', 'resolve', 'out', 'copy', 'discard'], ['resolve', 'reply', ...SENT], SENT],
    ['skipped', { status: 'submitted', round: 1, resolution: { did: 'no', declined: true } }, ['show', 'reply', 'resolve', 'out', 'copy', 'discard'], ['resolve', 'reply', ...SENT], SENT],
    ['resolved', { status: 'resolved', round: 1 }, ['show', 'reply', 'reopen', 'out', 'copy', 'discard'], ['reopen', 'reply', ...SENT], SENT],
    ['resolved on GitHub', { status: 'resolved', github: 'r1' }, ['show', 'reply', 'reopen', 'out', 'copy', 'discard'], ['reopen', 'reply', ...SENT], ['reopen', ...SENT]],
  ];
  for (const [name, c, menu, acts, offs] of cases) {
    const life = u.lifeOf({ id: 'x', ...c });
    assert.deepStrictEqual([ids(u.rowMenu(c, life)), u.rowActs(c, life).map(a => a.id)], [menu, acts], name);
    assert.deepStrictEqual([u.rowActs(c, life).filter(a => a.why).map(a => a.id), ids(u.rowMenu(c, life).filter(x => x.why))], [offs, offs], `${name}: off, saying why`);
    assert.deepStrictEqual(offs.map(id => u.keyAct({ out: ' ', discard: 'Backspace', reopen: '' }[id], c, life)), offs.map(() => ''), `${name}: the key of an action off does nothing`);
    const plus = name === 'answered' ? ['reply'] : [];
    assert.deepStrictEqual(new Set(ids(u.rowMenu(c, life)).filter(id => !['show', 'copy'].includes(id))), new Set([...acts, ...plus]), name);
  }
});

test('a round line in a tab: the tab\'s glyph, the word most rows share left to the glyph, the drafting pair', () => {
  const m = u.tabsModel(TABBED, {}), open1 = m.folds.open.find(f => f.id === 'r1'), open2 = m.folds.open.find(f => f.id === 'r2'), res = m.folds.resolved[0];
  assert.deepStrictEqual([u.foldGlyph('resolved', res.items, m.life), u.foldGlyph('open', open1.items, m.life), u.foldGlyph('open', open2.items, m.life), u.foldGlyph('open', open2.items, m.life, { live: true }), u.foldGlyph('open', [], m.life, { queued: true })],
    ['ok', 'you', 'open', 'run', 'wait'], 'Resolved is done whatever the round still waits on; Open asks you only where a row does');
  const fixed = [1, 2, 3].map(i => ({ id: 'x' + i, status: 'resolved', round: 1 }));
  assert.strictEqual(u.commonWord([...fixed, TABBED.comments[1]], m.life), 'fixed');
  assert.strictEqual(u.commonWord([fixed[0], TABBED.comments[1]], m.life), '', 'one of each: both say their word');
  assert.strictEqual(u.commonWord([TABBED.comments[2], { ...TABBED.comments[2], id: 'c2' }], m.life), '', 'what asks you always says so');
  const drafts = [draft('p'), draft('q'), { ...draft('r'), out: true }];
  assert.deepStrictEqual([u.draftingMeta(drafts.slice(0, 2)), u.draftingMeta(drafts), u.draftingMeta(drafts.slice(0, 1))], ['drafting · 2 comments', '2 going · 1 left out', 'drafting · 1 comment']);
  // open comments of earlier rounds going again: the round's one number split once, as Send round's Details split it
  const again = [
    [drafts.slice(0, 2), { again: 123 }, '2 drafts + 123 open from earlier rounds'],
    [drafts, { again: 123 }, '2 drafts + 123 open from earlier rounds · 1 left out'],
    [drafts.slice(0, 1), { again: 1 }, '1 draft + 1 open from earlier rounds'],
    [drafts.slice(0, 2), { again: 5, reviewer: true }, 'drafting · 2 comments'],
  ];
  for (const [d, o, want] of again) assert.strictEqual(u.draftingMeta(d, o), want);
  assert.deepStrictEqual(u.bandOf(m, 'open').map(p => [p.id, p.count, p.kind, p.on]), [['drafts', 1, 'open', false], ['open', 4, 'rp', true], ['resolved', 2, 'ok', false]]);
  assert.deepStrictEqual(u.bandOf({ tabs: [{ id: 'drafts', label: 'Drafts', count: 8 }, { id: 'open', label: 'Open', count: 8 }, { id: 'resolved', label: 'Resolved', count: 0 }] }, 'drafts').map(p => p.kind), ['open', 'rp', ''], 'Z6-09: 0 Resolved is an empty track');
});

test('a reply, and a discarded draft written again, keep the place and take the words', () => {
  assert.deepStrictEqual(u.draftFields({ file: 'a.go', side: 'new', start: 3, end: 4, anchor: 'x', body: 'old', severity: 'nit' }, 'new'), { file: 'a.go', side: 'new', start: 3, end: 4, anchor: 'x', body: 'new', severity: 'nit' });
});

test('the collapsed line: the drafts waiting, else what asks you, else how far the newest round is', () => {
  const stat = { title: 'Round 2', total: 2, counts: { ok: 0 } }, sent = TABBED.comments.slice(0, 6);
  assert.strictEqual(u.collapsedLine(u.tabsModel(TABBED, {}), stat), '1 draft');
  assert.strictEqual(u.collapsedLine(u.tabsModel({ ...TABBED, comments: sent }, {}), stat), 'Round 1 · 1 asks you');
  assert.strictEqual(u.collapsedLine(u.tabsModel({ ...TABBED, comments: sent.filter(c => c.id !== 'c') }, {}), stat), 'Round 2 · 0 of 2 fixed');
  assert.strictEqual(u.collapsedLine(u.tabsModel({ ...TABBED, comments: sent.filter(c => c.id !== 'c') }, {}), { ...stat, queued: true }), 'Round 2 · queued', 'a queued round has no fixed count');
  assert.strictEqual(u.collapsedLine(u.tabsModel({ ...TABBED, comments: sent.slice(0, 2) }, {}), stat), 'All resolved');
  assert.strictEqual(u.collapsedLine(u.tabsModel({ comments: [], rounds: [] }, {}), null), '');
});

test('a round\'s state is on its fold line once: no row repeats queued, and a round taken is not queued', () => {
  const at = '2026-01-10T12:00:00Z';
  const st = { round: 3, comments: [draft('q', { status: 'submitted', round: 2 }), draft('t', { status: 'submitted', round: 1 })],
    rounds: [{ n: 1, verdict: 'changes', delivered: 'taken', deliveredAt: at, comments: ['t'], outcome: { text: 'Fixed.', at } }, { n: 2, verdict: 'changes', queuedAt: at, comments: ['q'] }] };
  const m = u.tabsModel(st);
  assert.deepStrictEqual(m.folds.open.map(f => [f.label, f.queued]), [['Round 2', true], ['Round 1', false]]);
  assert.deepStrictEqual(m.folds.open.flatMap(f => f.items).map(c => m.life(c).word), ['', ''], 'the rows carry no round state');
  assert.deepStrictEqual(u.queuedRounds(st).map(r => r.n), [2]);
});

test('Send round says one number, every comment it carries: the drafts and the open ones that ride along (r29)', () => {
  const cases = [
    ['drafts alone', [2, 13, 0], ['Send round 2 to agent · 13', 'Sends 13 comments to the agent as round 2; nothing reaches GitHub']],
    ['open comments ride along: counted, not split', [2, 13, 5], ['Send round 2 to agent · 13', 'Sends 13 comments to the agent as round 2; nothing reaches GitHub']],
    ['a long review', [42, 144, 124], ['Send round 42 to agent · 144', 'Sends 144 comments to the agent as round 42; nothing reaches GitHub']],
    ['one', [1, 1, 0], ['Send round 1 to agent · 1', 'Sends 1 comment to the agent as round 1; nothing reaches GitHub']],
  ];
  for (const [name, args, want] of cases) assert.deepStrictEqual([u.sendLabel(...args), u.sendConsequence(...args)], want, name);
});

test('going: ticked drafts, covered-again and left out (A2-17)', () => {
  const drafts = (n, out = 0) => Array.from({ length: n }, (_, i) => ({ id: 'c' + i, status: 'draft', ...(i < out ? { out: true } : {}) }));
  const cases = [
    ['21 drafts, 1 unticked', drafts(21, 1), null, { all: 20, again: 0, out: 1 }],
    ['all ticked', drafts(3), null, { all: 3, again: 0, out: 0 }],
    ['with open comments sent again', drafts(13), { open: 18, drafts: 13 }, { all: 18, again: 5, out: 0 }],
    ['a sent comment is no draft', [...drafts(2), { id: 's', status: 'draft', round: 1 }, { id: 'o', status: 'open' }], null, { all: 2, again: 0, out: 0 }],
    ['none', [], null, { all: 0, again: 0, out: 0 }],
  ];
  for (const [name, comments, plan, want] of cases) assert.deepStrictEqual(u.going(comments, plan), want, name);
  const g = u.going(drafts(13), { open: 18, drafts: 13 });
  assert.strictEqual(u.sendLabel(2, g.all, g.again), 'Send round 2 to agent · 18', 'the button says every comment going, as Send round\'s button does');
});

test('a tag line is not a row\'s words: the row leads with the comment and carries the tag as a chip (A2-L01)', () => {
  const U = require('../web/commentsutil.js');
  const c = { body: 'Bot: Disagreement · support\n\nThe retry ceiling is a constant here; make it per account.' };
  assert.strictEqual(U.tagOf(c), 'Disagreement · support');
  assert.strictEqual(U.summaryOf(c), 'The retry ceiling is a constant here; make it per account.');
  const bold = { body: '**Disagreement · evidence**\nCite the right lines.' };
  assert.deepStrictEqual([U.tagOf(bold), U.summaryOf(bold)], ['Disagreement · evidence', 'Cite the right lines.']);
  // a comment whose only line is the tag keeps it as its words; plain comments have no tag
  assert.deepStrictEqual([U.tagOf({ body: 'Bot: Disagreement · product' }), U.summaryOf({ body: 'Bot: Disagreement · product' })], ['', 'Bot: Disagreement · product']);
  assert.deepStrictEqual([U.tagOf({ body: 'Does the tooltip show on touch?\nIt should.' }), U.summaryOf({ body: 'nit: rename this\nplease' })], ['', 'rename this please']);
});

test('a sent comment moved off its lines reads working while its round is live, outdated after (A2-L03)', () => {
  const U = require('../web/commentsutil.js');
  const c = { id: 'a', status: 'outdated', round: 3 };
  assert.deepStrictEqual(U.lifeOf(c, { live: 3 }), { tab: 'open', st: 'run', word: 'working', tone: 'run' });
  assert.strictEqual(U.lifeOf(c, { live: 0 }).word, 'outdated');
  assert.strictEqual(U.lifeOf({ ...c, round: 2 }, { live: 3 }).word, 'outdated');
  const st = { round: 4, rounds: [{ n: 2, delivered: true, outcome: { text: 'x' } }, { n: 3, delivered: true }], comments: [c, { id: 'b', status: 'outdated', round: 2 }, { id: 'z', status: 'resolved' }] };
  const m = U.tabsModel(st);
  assert.deepStrictEqual(m.folds.open.map(f => [f.label, f.items.map(x => m.life(x).word)]), [['Round 3', ['working']], ['Round 2', ['outdated']]]);
  assert.deepStrictEqual(m.folds.resolved.map(f => f.label), ['Outside a round']);
});

test('a row starts with a capital, but a reviewer\'s tag prefix reads as typed (N-P6)', () => {
  assert.deepStrictEqual([u.sentenceOf('the guard is missing'), u.sentenceOf('bOT: Blocking · rules'), u.sentenceOf('bot-2: nit'), u.sentenceOf(''), u.sentenceOf('note: the word after a colon')],
    ['The guard is missing', 'bOT: Blocking · rules', 'bot-2: nit', '', 'note: the word after a colon']);
});

test('a row\'s words keep what code spans hold and the case of a name from the code', () => {
  const U = require('../web/commentsutil.js');
  assert.deepStrictEqual([
    U.plainLine('the query says `ORDER BY issued_at DESC, id`, **not** _that_ order'),
    U.plainLine('see `proj-12_after_invoices_empty.png` and a_file.go'),
    U.summaryOf({ body: '`exportColumns` reads as a verb' }),
  ], ['the query says ORDER BY issued_at DESC, id, not that order', 'see proj-12_after_invoices_empty.png and a_file.go', 'exportColumns reads as a verb']);
  assert.deepStrictEqual(['exportColumns reads as a verb', 'issued_at is the column', 'rows.Err() is late', 'the guard is missing', 'e.g. this'].map(U.sentenceOf),
    ['exportColumns reads as a verb', 'issued_at is the column', 'rows.Err() is late', 'The guard is missing', 'E.g. this']);
});

test('Open says what it counts when some of it is outdated: the two sets the card counts apart', () => {
  const sent = (id, status, round = 1) => ({ id, status, round, path: 'a.go', line: 1, body: 'x' });
  const st = { round: 2, rounds: [{ n: 1, delivered: 'typed', outcome: 'done' }], comments: [sent('a', 'submitted'), sent('b', 'submitted'), sent('c', 'outdated'), sent('d', 'outdated'), sent('e', 'outdated'), sent('f', 'resolved')] };
  const m = u.tabsModel(st, {}), open = m.tabs.find(t => t.id === 'open');
  assert.deepStrictEqual([open.count, m.open, open.tip, u.openLine(m.open), u.openLine({ current: 4, outdated: 0 })], [5, { current: 2, outdated: 3 }, '2 on current lines · 3 outdated', '2 on current lines · 3 outdated', '']);
  assert.strictEqual(u.collapsedLine(m, null), '5 open · 3 outdated');
  const none = u.tabsModel({ ...st, comments: st.comments.filter(c => c.status !== 'outdated') }, {});
  assert.deepStrictEqual([none.tabs.find(t => t.id === 'open').tip, u.collapsedLine(none, null)], [undefined, '2 open']);
});

test('outsideMeta says what the fold outside a round holds', () => {
  const cases = [
    [[[{ updated: '2026-12-16T10:00:00Z' }, { updated: '2026-12-10T10:00:00Z' }, {}], 'resolved', t => (t === '2026-12-16T10:00:00.000Z' ? 'Dec 16' : '?')], '3 resolved · last Dec 16'],
    [[[{}], 'resolved', () => ''], '1 resolved'],
    [[[{}, {}], 'open', () => ''], '2 not sent in a round'],
  ];
  for (const [args, want] of cases) assert.strictEqual(u.outsideMeta(...args), want);
});

test('going: ticked drafts, covered-again and left out', () => {
  const drafts = Array.from({ length: 21 }, (_, i) => ({ id: `d${i}`, file: 'a.go', start: i + 1, end: i + 1, body: 'x', status: 'draft', round: 0, ...(i === 0 ? { out: true } : {}) }));
  assert.deepStrictEqual(u.going(drafts), { all: 20, again: 0, out: 1 });
  assert.deepStrictEqual(u.going(drafts, { round: 2, comments: drafts }), { all: 20, again: 0, out: 1 });
  // the round's head splits the one number the header counts, once: drafts + open from earlier rounds
  const open = Array.from({ length: 3 }, (_, i) => ({ id: `o${i}`, file: 'b.go', start: i + 1, end: i + 1, body: 'y', status: 'submitted', round: 1 }));
  const st = { round: 2, rounds: [{ n: 1, delivered: true, outcome: 'done' }], comments: [...drafts, ...open] };
  const g = u.going(st.comments, st), head = u.tabsModel(st, {}).folds.drafts[0];
  assert.deepStrictEqual([g, head.label, head.meta], [{ all: 23, again: 3, out: 1 }, 'Round 2', '20 drafts + 3 open from earlier rounds · 1 left out']);
  assert.strictEqual(u.tabsModel(st, { reviewer: true }).folds.drafts[0].meta, '20 going · 1 left out');
});

test('roundSaid: how far a round is, beside its title', () => {
  const cases = [
    [{ live: true, total: 5, counts: {} }, '5 working'],
    [{ queued: true, total: 5, counts: { ok: 0 } }, 'queued'],
    [{ total: 5, counts: { ok: 1 } }, '1 of 5 fixed'],
    [{ total: 0, counts: {}, label: 'Note' }, 'note'],
  ];
  for (const [s, want] of cases) assert.strictEqual(u.roundSaid(s), want);
});

test('openShape: compact only while the editor draws the comment inline', () => {
  const cases = [
    [{ id: 'a' }, { inline: true }, 'compact'],
    [{ id: 'a' }, { inline: true, maxed: true }, 'full'],
    [{ id: 'a' }, { inline: false }, 'full'],
    [{ id: 'a', kind: 'doc' }, { inline: true }, 'full'],
    [{ id: 'a', kind: 'media' }, { inline: true }, 'full'],
    [null, { inline: true }, 'full'],
  ];
  for (const [c, opts, want] of cases) assert.strictEqual(u.openShape(c, opts), want, JSON.stringify([c, opts]));
});

test('draftMeta: an open draft\'s tick, state, chips and place, as its card in the diff reads them', () => {
  const comments = [draft('x', { triage: 'you', severity: 'blocking', reason: 'plan conflict' }), draft('y', { severity: 'nit', out: true }), draft('z', { severity: 'question' })];
  const pick = m => [m.on, m.state, m.sev, m.triage, m.chip, m.at && `${m.at.k}/${m.at.n}`];
  const cases = [
    ['x', { reviewer: true }, [true, 'Publishes', 'blocking', 'you', 'plan conflict', '1/3']],
    ['x', { reviewer: false }, [true, 'In the round', 'blocking', 'you', 'plan conflict', '1/3']],
    ['y', { reviewer: true }, [false, 'Left out', 'nit', 'fyi', 'FYI', '3/3']],
    ['z', { reviewer: true }, [true, 'Publishes', 'question', 'you', 'your decision', '2/3']],
  ];
  for (const [id, opts, want] of cases) assert.deepStrictEqual(pick(u.draftMeta(comments.find(c => c.id === id), comments, opts)), want, id + JSON.stringify(opts));
});

test('r21 A2: a list sections its rows by what they are on: Code (by repo), Plan, each QA report, other documents, Media', () => {
  const doc = (id, name, more = {}) => ({ id, kind: 'doc', doc: { key: 'ACME-12', name, ...more }, start: 4, end: 6, body: id, status: 'draft' });
  const items = [
    { id: 'm1', kind: 'media', media: { name: 'qa-2/login-after.png' }, body: 'm1', status: 'draft' },
    doc('q17', 'ACME-12-qa-17.md', { heading: 'R-05' }),
    doc('p1', 'ACME-12-plan.md', { role: 'plan', heading: 'Approach' }),
    draft('w1', { file: 'web/app.js', start: 3 }),
    doc('h1', 'ACME-12-handoff.md', { role: 'handoff' }),
    doc('r1', 'ACME-12-research-notes.md'),
    draft('a1', { file: 'api/store.go', start: 9 }),
    doc('q3', 'ACME-12-qa-3.md'),
    draft('a2', { file: 'api/backoff.go', start: 2 }),
  ];
  const cases = [
    { name: 'mixed, two repos', items, repoOf: f => f.split('/')[0],
      want: [['code', 'Code', ['w1', 'a1', 'a2'], [['api', ['a1', 'a2']], ['web', ['w1']]]], ['plan', 'Plan', ['p1'], null], ['doc:ACME-12-qa-3.md', 'QA 3 report', ['q3'], null],
        ['doc:ACME-12-qa-17.md', 'QA 17 report', ['q17'], null], ['doc:ACME-12-handoff.md', 'Hand-off', ['h1'], null], ['doc:ACME-12-research-notes.md', 'Research notes', ['r1'], null], ['media', 'Media', ['m1'], null]], heads: true },
    { name: 'code in one repo: no repo heads', items: items.filter(c => !c.kind || c.id === 'p1'), repoOf: () => 'api',
      want: [['code', 'Code', ['w1', 'a1', 'a2'], null], ['plan', 'Plan', ['p1'], null]], heads: true },
    { name: 'a single kind: no heads', items: items.filter(c => !c.kind), repoOf: f => f.split('/')[0],
      want: [['code', 'Code', ['w1', 'a1', 'a2'], [['api', ['a1', 'a2']], ['web', ['w1']]]]], heads: false },
    { name: 'nothing', items: [], repoOf: null, want: [], heads: false },
  ];
  for (const c of cases) {
    const got = u.sectionsOf(c.items, { repoOf: c.repoOf });
    assert.deepStrictEqual(got.map(s => [s.id, s.name, s.items.map(x => x.id), s.repos && s.repos.map(r => [r.repo, r.items.map(x => x.id)])]), c.want, c.name);
    assert.strictEqual(u.heads(got), c.heads, c.name);
  }
});

test('r21 A2: under its head a row says the passage only; code keeps file:line, a capture its name', () => {
  const cases = [
    [{ kind: 'doc', doc: { name: 'ACME-12-qa-17.md', heading: 'R-05' }, start: 12, end: 13 }, 'R-05'],
    [{ kind: 'doc', doc: { name: 'ACME-12-qa-17.md' }, start: 12, end: 13 }, 'L12–13'],
    [{ kind: 'doc', doc: { role: 'plan', name: 'ACME-12-plan.md', heading: 'Rollout' }, start: 5, end: 5 }, 'Rollout'],
    [{ file: 'api/store.go', start: 7 }, 'store.go:7'],
    [{ kind: 'media', media: { name: 'qa-2/approved.png' } }, 'approved.png'],
  ];
  for (const [c, short] of cases) assert.strictEqual(u.shortPlace(c), short);
  // the ticket's key is said by the head and the header: a heading or a capture's name drops it
  const keyed = [
    [{ kind: 'doc', doc: { key: 'PROJ-12', name: 'PROJ-12-qa-1.md', heading: 'PROJ-12 QA 1' }, start: 1 }, 'QA 1'],
    [{ kind: 'doc', doc: { key: 'PROJ-12', name: 'PROJ-12-review.md', heading: 'PROJ-12 — Export invoices as CSV' }, start: 1 }, 'Export invoices as CSV'],
    [{ kind: 'doc', doc: { key: 'PROJ-12', name: 'PROJ-12-plan.md', heading: 'PROJ-12' }, start: 3, end: 3 }, 'L3'],
    [{ kind: 'doc', doc: { key: 'PROJ-12', name: 'PROJ-12-qa-1.md', heading: 'Criteria › R-03' }, start: 9 }, 'Criteria › R-03'],
    [{ kind: 'media', media: { name: 'qa-1/proj-12_after_export.webm' } }, 'after_export.webm'],
  ];
  for (const [c, short] of keyed) assert.strictEqual(u.shortPlace(c, { key: 'PROJ-12' }), short);
  assert.deepStrictEqual(cases.map(([c]) => u.sectionOf(c).name), ['QA 17 report', 'QA 17 report', 'Plan', 'Code', 'Media']);
});

test('sendOf: Send round\'s round and counts from the review once read, else from the ticket\'s summary, the same either way (Z4-22)', () => {
  const c = (status, round, out = false) => ({ id: `${status}${round}${Math.random()}`, file: 'api/store.go', side: 'new', start: 7, end: 7, body: 'x', status, round, ...(out ? { out: true } : {}) });
  const times = (n, f) => Array.from({ length: n }, f);
  // each row's summary is what the server counts of the same comments (internal/review sending_test.go's rows)
  const cases = [
    ['drafts go', [c('draft', 0), c('draft', 0)], { round: 2, going: 2, in: 2 }, { n: 2, all: 2, again: 0, out: 0, in: 2 }],
    ['a draft left out stays', [c('draft', 0), c('draft', 0, true)], { round: 1, going: 1, in: 1, out: 1 }, { n: 1, all: 1, again: 0, out: 1, in: 1 }],
    ['open comments of a round sent go again', [c('draft', 0), c('submitted', 1), c('submitted', 1)], { round: 2, going: 3, in: 1 }, { n: 2, all: 3, again: 2, out: 0, in: 1 }],
    ['the demo\'s PROJ-12', [...times(7, () => c('draft', 0)), ...times(3, () => c('outdated', 1)), ...times(5, () => c('submitted', 1))], { round: 2, going: 12, in: 7 }, { n: 2, all: 12, again: 5, out: 0, in: 7 }],
  ];
  for (const [name, comments, summary, want] of cases) {
    const state = { round: summary.round, comments, rounds: [{ n: summary.round - 1, verdict: 'changes', delivered: 'x' }] };
    assert.deepStrictEqual(u.sendOf(state, summary), want, `${name}: the review read`);
    assert.deepStrictEqual(u.sendOf(null, summary), want, `${name}: the summary before it is read`);
  }
  assert.strictEqual(u.sendOf(null, null), null, 'neither: no Send round');
});

// ---- the PR reviewers' threads on GitHub beside the review's own (prs-back)

const pu = require('../web/prsutil.js');
const PR = 'https://github.com/acme/api/pull/41';
const FEEDBACK = { prs: [{ url: PR, items: [
  { id: 'T1', kind: 'thread', url: PR + '#discussion_r1', author: 'dana', at: '2026-12-01T10:00:00Z', body: 'Close the file here', resolved: false, rel: 'api/export.go', path: 'export.go', line: 14, startLine: 12, side: 'new', replies: [{ author: 'jo', mine: true, at: '2026-12-01T11:00:00Z', body: 'Will do' }] },
  { id: 'T2', kind: 'thread', url: PR + '#discussion_r2', author: 'sam', at: '2026-12-01T10:05:00Z', body: 'Name it rows', resolved: true, rel: 'api/export.go', line: 30 },
  { id: 'T3', kind: 'thread', url: PR + '#discussion_r3', author: 'dana', at: '2026-12-01T10:06:00Z', body: 'Stream it', resolved: false, rel: 'api/csv.go', line: 5 },
  { id: 'R1', kind: 'review', url: PR + '#pullrequestreview-1', author: 'dana', at: '2026-12-01T10:07:00Z', body: 'A few things', state: 'CHANGES_REQUESTED', resolved: false },
  { id: 'M1', kind: 'thread', author: 'jo', mine: true, at: '2026-12-01T10:08:00Z', body: 'mine', rel: 'api/export.go', line: 3 },
  { id: 'B1', kind: 'comment', author: 'ci-bot', bot: true, at: '2026-12-01T10:09:00Z', body: 'Coverage 80%' },
] }] };
const OPTS = { refOf: pu.refOf, draftBody: pu.draftBody };

test('the reviewers\' threads on GitHub are rows of the pane, in the round that sent them', () => {
  const t3 = FEEDBACK.prs[0].items[2];
  const st = { round: 3, comments: [draft('ours', { status: 'submitted', round: 1 }), draft('copy', { body: pu.draftBody(t3, 'api#41'), status: 'submitted', round: 2, file: 'api/csv.go', start: 5 })],
    rounds: [{ n: 1, comments: ['ours'] }, { n: 2, comments: ['copy'], prFeedback: ['T1'] }] };
  const gh = u.ghComments(FEEDBACK, st, OPTS);
  assert.deepStrictEqual(gh.map(c => [c.id, c.status, c.round, c.file, c.start, c.end, c.gh.author]), [
    ['gh:T1', 'open', 2, 'api/export.go', 12, 14, 'dana'], ['gh:T2', 'resolved', 0, 'api/export.go', 30, 30, 'sam'], ['gh:T3', 'open', 2, 'api/csv.go', 5, 5, 'dana'], ['gh:R1', 'open', 0, '', 0, 0, 'dana']],
  'mine and a bot\'s not sent are left out; T1 a round of PR feedback sent, T3 by the draft Include in round made of it');
  assert.deepStrictEqual([gh[0].gh.ref, gh[0].gh.url, gh[0].gh.replies.length, u.placeOf(gh[3]), u.whoOf(gh[0]), u.linkOf(gh[1])], ['api#41', PR + '#discussion_r1', 1, 'api#41', 'gh:dana', PR + '#discussion_r2']);
  const m = u.tabsModel(st, { github: gh });
  const folds = tab => m.folds[tab].map(f => [f.label, f.items.map(c => c.id)]);
  assert.deepStrictEqual(folds('open'), [['On GitHub', ['gh:R1']], ['Round 2', ['copy', 'gh:T3', 'gh:T1']], ['Round 1', ['ours']]], 'open: those no round sent at the top, the rest in their round');
  assert.deepStrictEqual(folds('resolved'), [['On GitHub', ['gh:T2']]]);
  assert.deepStrictEqual(m.sources.map(x => [x.id, x.count, x.on]), [['all', 6, true], ['ours', 2, false], ['github', 4, false]]);
  assert.deepStrictEqual(u.tabsModel(st, { github: gh, source: 'github' }).folds.open.map(f => [f.label, f.items.map(c => c.id)]), [['On GitHub', ['gh:R1']], ['Round 2', ['gh:T3', 'gh:T1']]], 'GitHub alone');
  assert.deepStrictEqual(u.tabsModel(st, { github: gh, source: 'ours' }).folds.open.map(f => f.items.map(c => c.id)), [['copy'], ['ours']], 'ours alone');
  assert.deepStrictEqual(u.tabsModel(st, {}).sources, [], 'no threads read: no filter');
  assert.deepStrictEqual([m.life(gh[0]), m.life(gh[1]).tab], [{ tab: 'open', st: 'open', word: '', tone: '' }, 'resolved']);
});

test('a thread included in the next round says so until the round goes', () => {
  const t3 = FEEDBACK.prs[0].items[2];
  const st = { round: 1, comments: [draft('copy', { body: pu.draftBody(t3, 'api#41') })], rounds: [] };
  const c = u.ghComments(FEEDBACK, st, OPTS).find(x => x.id === 'gh:T3');
  assert.deepStrictEqual([c.round, c.gh.drafted, u.ghLife(c).word], [0, true, 'in next round']);
  const bot = u.ghComments(FEEDBACK, { comments: [], rounds: [{ n: 1, prFeedback: ['B1'] }] }, OPTS).find(x => x.id === 'gh:B1');
  assert.strictEqual(bot.round, 1, 'a bot\'s report a round sent shows in it');
});

test('a GitHub thread\'s actions are the Feedback tab\'s: Reply on GitHub, Resolve or Unresolve, Open on GitHub', () => {
  const gh = u.ghComments(FEEDBACK, { comments: [], rounds: [] }, OPTS), [open, resolved, , review] = gh;
  const ids = (c, f = u.rowActs) => f(c, u.ghLife(c)).map(x => (x === '-' ? '-' : `${x.id}:${x.label}`));
  assert.deepStrictEqual(ids(open), ['reply:Reply on GitHub', 'resolve:Resolve', 'github:Open on GitHub']);
  assert.deepStrictEqual(ids(resolved), ['reply:Reply on GitHub', 'reopen:Unresolve', 'github:Open on GitHub']);
  assert.deepStrictEqual(ids(review), ['reply:Reply on GitHub', 'github:Open on GitHub'], 'a review summary has no thread to resolve');
  assert.deepStrictEqual(ids(open, u.rowMenu), ['show:Show in editor', 'reply:Reply on GitHub', 'resolve:Resolve', 'github:Open on GitHub', '-', 'copy:Copy link']);
  assert.deepStrictEqual(['r', 'x', 'o', 'e', ' ', 'backspace'].map(k => u.keyAct(k, open, u.ghLife(open))), ['reply', 'resolve', 'show', '', '', ''], 'no edit, leave out or discard: it is the reviewer\'s');
  assert.deepStrictEqual(u.keyAct('x', resolved, u.ghLife(resolved)), '', 'X resolves only what is open');
});
