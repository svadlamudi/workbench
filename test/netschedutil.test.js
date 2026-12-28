// Tests for web/netschedutil.js: the request scheduler's classes, which request goes next, joins,
// the workspace a read is for, and the poll leader across tabs.
const test = require('node:test');
const assert = require('node:assert');
const u = require('../web/netschedutil.js');

const ORIGIN = 'http://workbench.test:7878';

test('apiPath: the page\'s own /api/ only', () => {
  for (const [url, want] of [
    ['/api/changes?project=p', '/api/changes'],
    ['http://workbench.test:7878/api/dashboard', '/api/dashboard'],
    ['http://elsewhere.test/api/dashboard', ''],
    ['/app.js', ''],
    ['http://[bad', ''],
  ]) assert.strictEqual(u.apiPath(url, ORIGIN), want, url);
});

test('classify: writes and reads after input are interactive, polls without input background, the rest visible', () => {
  for (const [name, req, want] of [
    ['a write', { method: 'POST', path: '/api/tickets/resume', now: 99999 }, 'interactive'],
    ['a read just after a click', { path: '/api/changes', now: 1000, lastInput: 200 }, 'interactive'],
    ['a read long after', { path: '/api/changes', now: 5000, lastInput: 200 }, 'visible'],
    ['a poll without input', { path: '/api/dashboard', now: 5000, lastInput: 200 }, 'background'],
    ['a poll just after a click', { path: '/api/dashboard', now: 1000, lastInput: 200 }, 'visible'],
    ['any read of a hidden tab', { path: '/api/changes', now: 1000, lastInput: 900, hidden: true }, 'background'],
    ['a write of a hidden tab', { method: 'DELETE', path: '/api/sessions', hidden: true }, 'interactive'],
    ['asked as background', { path: '/api/changes', now: 1000, lastInput: 900, sched: 'background' }, 'background'],
    ['an unknown sched is ignored', { path: '/api/changes', now: 5000, sched: 'urgent' }, 'visible'],
    ['fetch\'s own priority is not a class', { path: '/api/changes', now: 5000, priority: 'background' }, 'visible'],
  ]) assert.strictEqual(u.classify(req), want, name);
});

test('canStart and pick: 4 at most, 2 held for interactive, background at most 2, the most urgent oldest first', () => {
  const c = (interactive, visible, background, stuck = 0) => ({ interactive, visible, background, stuck });
  for (const [name, counts, want] of [
    ['none out', c(0, 0, 0), [true, true, true]],
    ['2 visible out: only interactive', c(0, 2, 0), [true, false, false]],
    ['1 visible 1 background out', c(0, 1, 1), [true, false, false]],
    ['1 background out', c(0, 0, 1), [true, true, true]],
    ['1 interactive out', c(1, 0, 0), [true, true, true]],
    ['2 interactive out: the rest would leave none spare', c(2, 0, 0), [true, false, false]],
    ['3 interactive out', c(3, 0, 0), [true, false, false]],
    ['4 out', c(2, 2, 0), [false, false, false]],
    ['4 out, 2 of them stuck: interactive goes', c(2, 2, 0, 2), [true, false, false]],
  ]) assert.deepStrictEqual(['interactive', 'visible', 'background'].map(cls => u.canStart(cls, counts)), want, name);
  const q = [{ cls: 'background' }, { cls: 'visible' }, { cls: 'interactive' }, { cls: 'interactive' }];
  for (const [name, counts, want] of [
    ['interactive first', c(0, 0, 0), 2],
    ['4 out: nothing', c(4, 0, 0), -1],
    ['4 out, all stuck: interactive still goes', c(4, 0, 0, 4), 2],
    ['interactive past 2 visible out', c(0, 2, 0), 2],
  ]) assert.strictEqual(u.pick(q, counts), want, name);
  assert.strictEqual(u.pick([{ cls: 'background' }, { cls: 'visible' }], c(0, 0, 1)), 1, 'visible before background');
  assert.strictEqual(u.pick([{ cls: 'background' }], c(0, 0, 0)), 0, 'background when nothing else waits');
  assert.strictEqual(u.pick([], c(0, 0, 0)), -1, 'nothing queued');
});

test('joinKey and joins: identical reads share one request; a fresh retry does not join an old one', () => {
  for (const [args, want] of [
    [['GET', 'http://h/api/a?x=1', false], 'GET http://h/api/a?x=1'],
    [['HEAD', 'http://h/api/f', false], 'HEAD http://h/api/f'],
    [['POST', 'http://h/api/a', true], null],
    [['GET', 'http://h/api/a', true], null],
  ]) assert.strictEqual(u.joinKey(...args), want, args.join(' '));
  for (const [cls, age, want] of [['background', 9000, true], ['visible', 9000, true], ['interactive', 300, true], ['interactive', 1000, false]]) {
    assert.strictEqual(u.joins(cls, age), want, `${cls} ${age}`);
  }
});

test('tagOf, isFor and stale: a read is for the workspace its query names', () => {
  const A = { path: '/ws/KEY-1', pid: 'key-1' }, B = { path: '/ws/KEY-2', pid: 'key-2' };
  for (const [url, tag, forA, staleAB] of [
    ['/api/changes?project=key-1&base=', { workspace: '', project: 'key-1' }, true, true],
    ['/api/reviews/rounds/changes?workspace=%2Fws%2FKEY-1', { workspace: '/ws/KEY-1', project: '' }, true, true],
    ['/api/prs/workspace?ws=%2Fws%2FKEY-1', { workspace: '/ws/KEY-1', project: '' }, true, true],
    ['/api/tree?project=%2Fws%2FKEY-1', { workspace: '', project: '/ws/KEY-1' }, true, true],
    ['/api/changes?project=key-2', { workspace: '', project: 'key-2' }, false, false],
    ['/api/dashboard', { workspace: '', project: '' }, false, false],
  ]) {
    const t = u.tagOf(url, ORIGIN);
    assert.deepStrictEqual([t, u.isFor(t, A), u.stale(t, A, B)], [tag, forA, staleAB], url);
  }
  assert.strictEqual(u.stale(u.tagOf('/api/changes?project=key-1', ORIGIN), A, A), false, 'the same workspace again');
  assert.strictEqual(u.stale(u.tagOf('/api/changes?project=key-1', ORIGIN), null, B), false, 'no workspace before');
});

test('forShown and firstRead: in a switch\'s quiet, the first read of a poll for the workspace shown goes visible', () => {
  const ws = { path: '/ws/KEY-9', pid: 'key-9', key: 'KEY-9' }, enc = encodeURIComponent(ws.path);
  for (const [url, want] of [
    ['/api/tickets/plans?key=KEY-9', true], ['/api/artifacts?key=KEY-9', true], ['/api/tickets/merge?key=KEY-9', true],
    [`/api/sessions?workspace=${enc}`, true], [`/api/envs?workspace=${enc}`, true], [`/api/reviews?workspace=${enc}`, true],
    ['/api/drafts?project=key-9', true], [`/api/prs/workspace?ws=${enc}`, true],
    ['/api/tickets/plans?key=KEY-8', false], ['/api/drafts?project=key-8', false], ['/api/dashboard', false],
  ]) assert.strictEqual(u.forShown(url, ORIGIN, ws), want, url);
  assert.strictEqual(u.forShown('/api/tickets/plans?key=KEY-9', ORIGIN, { path: '/ws/x', pid: 'x', key: '' }), false, 'a workspace with no ticket');
  assert.strictEqual(u.forShown('/api/drafts?project=key-9', ORIGIN, null), false, 'no workspace shown');
  const first = { cls: 'background', quiet: true, path: '/api/tickets/plans', url: '/api/tickets/plans?key=KEY-9', origin: ORIGIN, ws, asked: new Set() };
  for (const [name, over, want] of [
    ['the first read in the quiet', {}, 'visible'],
    ['a second one', { asked: new Set(['/api/tickets/plans']) }, 'background'],
    ['after the quiet', { quiet: false }, 'background'],
    ['asked for as background', { sched: 'background' }, 'background'],
    ['of a hidden tab', { hidden: true }, 'background'],
    ['of another workspace', { url: '/api/tickets/plans?key=KEY-8' }, 'background'],
    ['no poll', { path: '/api/tickets/docs', url: '/api/tickets/docs?key=KEY-9' }, 'background'],
    ['visible already', { cls: 'visible' }, 'visible'],
    ['interactive', { cls: 'interactive' }, 'interactive'],
  ]) assert.strictEqual(u.firstRead({ ...first, ...over }), want, name);
});

test('lease: a shown tab takes a free, lapsed or hidden tab\'s lease; a hidden one keeps its own or takes a free one', () => {
  const T = 10000, L = u.LEASE_MS;
  for (const [name, cur, me, shown, want, shownPeer = false] of [
    ['none: take it', null, 'a', true, { id: 'a', until: T + L, shown: true }],
    ['mine: renew', { id: 'a', until: T + 500, shown: true }, 'a', true, { id: 'a', until: T + L, shown: true }],
    ['another shown tab\'s, live: leave it', { id: 'b', until: T + 500, shown: true }, 'a', true, { id: 'b', until: T + 500, shown: true }],
    ['another\'s, lapsed: take it', { id: 'b', until: T, shown: true }, 'a', true, { id: 'a', until: T + L, shown: true }],
    ['a hidden tab\'s, live: a shown tab takes it', { id: 'b', until: T + 500, shown: false }, 'a', true, { id: 'a', until: T + L, shown: true }],
    ['hidden, mine: keep it, as hidden', { id: 'a', until: T + 500, shown: true }, 'a', false, { id: 'a', until: T + L, shown: false }],
    ['hidden, another\'s: leave it', { id: 'b', until: T + 500, shown: false }, 'a', false, { id: 'b', until: T + 500, shown: false }],
    ['hidden, none: take it (every tab hidden: one still polls)', null, 'a', false, { id: 'a', until: T + L, shown: false }],
    ['hidden, a shown tab\'s lapsed: leave it while that tab is about', { id: 'b', until: T, shown: true }, 'a', false, { id: 'b', until: T, shown: true }, true],
    ['hidden, none, a shown tab about: leave it to that one', null, 'a', false, null, true],
    ['hidden, another\'s lapsed, no shown tab about: take it', { id: 'b', until: T, shown: false }, 'a', false, { id: 'a', until: T + L, shown: false }],
  ]) assert.deepStrictEqual(u.lease(cur, me, shown, T, shownPeer), want, name);
});

test('follow: what a tab does with a background read the leader may answer', () => {
  const T = 100000;
  for (const [name, args, want] of [
    ['a fresh answer from the leader', { leader: false, hidden: false, answer: { at: T - 1000 }, now: T }, 'fresh'],
    ['the leader asks', { leader: true, hidden: false, answer: null, now: T }, 'send'],
    ['the leader, a fresh answer from a fallback', { leader: true, hidden: false, answer: { at: T - 100 }, now: T }, 'fresh'],
    ['a follower, the leader polls it', { leader: false, hidden: false, answer: { at: T - 6000 }, now: T }, 'wait'],
    ['a tab alone, an old answer', { leader: false, hidden: false, answer: { at: T - 60000 }, now: T }, 'send'],
    ['a tab alone, never answered', { leader: false, hidden: false, answer: null, now: T }, 'send'],
    ['a follower, never answered: the leader may ask it', { leader: false, hidden: false, answer: null, now: T, other: true }, 'wait'],
    ['a follower that waited in vain lately asks itself', { leader: false, hidden: false, answer: null, now: T, other: true, ownAt: T - 5000 }, 'send'],
    ['and waits again some time later', { leader: false, hidden: false, answer: null, now: T, other: true, ownAt: T - 60000 }, 'wait'],
    ['a hidden tab never asks while another leads', { leader: false, hidden: true, answer: null, now: T, other: true }, 'hold'],
    ['a hidden leader asks', { leader: true, hidden: true, answer: null, now: T }, 'send'],
    ['a hidden tab takes a fresh answer', { leader: false, hidden: true, answer: { at: T - 10 }, now: T }, 'fresh'],
  ]) assert.strictEqual(u.follow(args), want, name);
});
