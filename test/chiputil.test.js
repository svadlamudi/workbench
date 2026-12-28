// Tests for web/chiputil.js, the one state chip of a workspace: its ten states, the renderer the
// header and the hover card share, and the age.
const test = require('node:test');
const assert = require('node:assert');
const u = require('../web/chiputil.js');

const NOW = Date.parse('2026-01-10T12:00:00Z');
const ago = min => new Date(NOW - min * 60000).toISOString();
const BUILD = ['Research', 'Plan', 'Implement', 'QA', 'Review', 'Ship'];
const stage = at => ({ cur: BUILD[at].toLowerCase(), steps: BUILD.map((label, i) => ({ id: label.toLowerCase(), label, done: i < at, cur: i === at })) });
const step = (word, actor, tone, next = '', primary = '') => ({ word, actor, tone, next, primary, count: 0 });
test('a parked workspace reads Parked and how long, in grey, with no action to start a session', () => {
  const C = require('../web/chiputil.js');
  const it = { path: '/w/P-1', key: 'P-1', kind: 'ticket', asks: [], parked: true, since: new Date(Date.parse('2026-03-30T12:00:00Z') - 29 * 86400e3).toISOString(), step: { word: 'Parked', actor: 'none', tone: 'idle', next: 'Parked', primary: '', count: 0 } };
  const c = C.chipOf(it, { now: Date.parse('2026-03-30T12:00:00Z'), primary: { id: 'resume', label: 'Start new session…' }, activity: { exitCode: 1 } });
  assert.deepStrictEqual([c.state, c.tone, c.word, c.detail, c.age, c.action, c.target.kind], ['park', 'idle', 'Parked', '', '29d', null, 'workspace'], 'no ticket on the board: nothing to unpark');
  assert.match(C.html(c, { full: true }), /Parked/);
  assert.doesNotMatch(C.html(c, { full: true }), /Start new session|cseg/);
  const t = C.chipOf({ ...it, ticket: { key: 'P-1', status: 'parked' } }, { now: Date.parse('2026-03-30T12:00:00Z'), primary: { id: 'resume', label: 'Start new session…' } });
  assert.deepStrictEqual([t.word, t.age, t.action.label, t.action.kind, t.target.kind], ['Parked', '29d', 'Unpark…', 'quiet', 'unpark'], 'a ticket\'s chip carries a neutral Unpark');
  assert.match(C.html(t, { full: true }), /class="cseg q[^"]*"[^>]*>Unpark…/);
  const far = C.afar(t, it);
  assert.deepStrictEqual([far.action.label, far.target.kind], ['Unpark…', 'unpark'], 'it only opens a chooser, so a card may run it from afar');
  const quiet = C.chipOf({ ...it, ticket: { key: 'P-1', status: 'staging' }, step: { ...it.step, word: 'Quiet' } }, { now: Date.parse('2026-03-30T12:00:00Z') });
  assert.deepStrictEqual([quiet.state, quiet.word, quiet.age, quiet.action, quiet.target.kind], ['park', 'Quiet', '29d', null, 'workspace'], 'a quiet one says Quiet and how long, with no Unpark: nothing parked it');
});

const item = (at, st, over = {}) => ({ path: '/w/PROJ-412', key: 'PROJ-412', kind: 'ticket', asks: [], stage: stage(at), step: st, since: '', changed: 0, ...over });
const ask = (kind, title, over = {}) => ({ id: kind + ':' + title, kind, title, state: 'open', ...over });
const primary = (id, label, consequence = '') => ({ id, label, consequence, disabled: '' });
const icon = (name, size) => `<svg data-i="${name}" width="${size}"></svg>`;
const brief = c => ({ state: c.state, tone: c.tone, icon: c.icon, word: c.word, detail: c.detail, age: c.age, action: c.action && { label: c.action.label, kind: c.action.kind }, target: c.target.kind });

const decisions = ask('gate', 'on the brief', { questions: [{ id: '1', text: 'Scope' }, { id: '2', text: 'Effort' }] });
const STATES = {
  work: [item(2, step('Working', 'agent', 'work', 'Agent: implement + test'), { since: ago(4) }), { activity: { writing: '/w/PROJ-412/api/internal/upload/retry.go' } },
    { state: 'work', tone: 'work', icon: 'dot', word: 'Working', detail: 'writing upload/retry.go', age: '4m', action: null, target: 'terminal' }],
  turn: [item(0, step('Decide', 'you', 'you', 'Decide'), { asks: [decisions] }), { primary: primary('plan-answers', 'Decide…') },
    { state: 'turn', tone: 'you', icon: 'dot', word: '2 decisions', detail: 'on the brief', age: '', action: { label: 'Decide…', kind: 'primary' }, target: 'primary' }],
  hand: [item(4, step('Review', 'you', 'you', 'Review hand-off'), { asks: [ask('handoff', 'Hand-off ready')], changed: 8 }), { primary: primary('answer-ask', 'Review hand-off') },
    { state: 'hand', tone: 'you', icon: 'dot', word: 'Hand-off ready', detail: '8 files', age: '', action: { label: 'Review hand-off', kind: 'primary' }, target: 'primary' }],
  drafts: [item(4, step('Review', 'you', 'you', 'Publish 3 drafts'), { kind: 'review', asks: [ask('drafts', '3 drafts to submit')] }), { primary: primary('publish', 'Review drafts') },
    { state: 'drafts', tone: 'you', icon: 'dot', word: '3 drafts', detail: 'to submit', age: '', action: { label: 'Review drafts', kind: 'primary' }, target: 'primary' }],
  ci: [item(5, step('Watching', 'others', 'idle', 'Waiting on CI and reviewers · 1 PR open'), { since: ago(6) }), { pr: { prs: [{ repo: 'api', number: 431, ci: 'red' }] } },
    { state: 'ci', tone: 'fail', icon: 'x', word: 'CI failing', detail: 'checks on api#431', age: '6m', action: { label: 'Open checks', kind: 'quiet' }, target: 'checks' }],
  stop: [item(2, step('Stopped', 'none', 'fail', 'Resume the agent')), { primary: primary('resume', 'Resume'), activity: { exitCode: 1, exitReason: 'status 1' } },
    { state: 'stop', tone: 'fail', icon: 'x', word: 'Agent stopped', detail: 'during Implement · exit 1', age: '', action: { label: 'Resume', kind: 'quiet' }, target: 'primary' }],
  pause: [item(2, step('Paused', 'none', 'idle', 'Paused by you'), { since: ago(12) }), { primary: primary('stop-pending', 'Continue') },
    { state: 'pause', tone: 'idle', icon: 'pause', word: 'Paused', detail: 'at Implement', age: '12m', action: { label: 'Continue', kind: 'quiet' }, target: 'primary' }],
  idle: [item(1, step('Idle', 'agent', 'idle', ''), { since: ago(120) }), {},
    { state: 'idle', tone: 'idle', icon: 'dot', word: 'Idle', detail: 'nothing running', age: '2h', action: null, target: 'terminal' }],
  done: [item(5, step('Done', 'none', 'done', 'Merged'), { since: ago(2 * 1440) }), { pr: { prs: [{ repo: 'api', number: 431, ci: 'green' }] }, canClean: true },
    { state: 'done', tone: 'done', icon: 'check', word: 'Merged', detail: 'api#431', age: '2d', action: { label: 'Clean up…', kind: 'quiet' }, target: 'cleanup' }],
  multi: [item(0, step('Decide', 'you', 'you', 'Decide'), { asks: [decisions, ask('question', 'Which repo?'), ask('turn', 'Your turn')] }), { primary: primary('plan-answers', 'Decide…') },
    { state: 'multi', tone: 'you', icon: 'dot', word: 'Decisions', detail: 'on the brief', age: '', action: { label: 'Decide…', kind: 'primary' }, target: 'primary' }],
};

test('chipOf: the ten states, each its tone, icon, words, action and target', () => {
  for (const [name, [it, ctx, want]] of Object.entries(STATES)) assert.deepStrictEqual(brief(u.chipOf(it, { now: NOW, ...ctx })), want, name);
});

test('chipOf: only the working chip pulses; several asks carry a count and the next one its own action', () => {
  const chips = Object.fromEntries(Object.entries(STATES).map(([name, [it, ctx]]) => [name, u.chipOf(it, { now: NOW, ...ctx })]));
  assert.deepStrictEqual(Object.keys(chips).filter(k => chips[k].pulse), ['work']);
  assert.deepStrictEqual(chips.multi.count, { at: 1, of: 3 });
  assert.strictEqual(chips.turn.count, null);
  const [it, ctx] = STATES.multi;
  const second = u.chipOf(it, { now: NOW, ...ctx, askAt: 1 });
  assert.deepStrictEqual([second.word, second.detail, second.count, second.action.label, second.target.kind, second.target.ask.kind], ['Question', 'Which repo?', { at: 2, of: 3 }, 'Reply…', 'ask', 'question']);
  assert.strictEqual(u.chipOf(it, { now: NOW, ...ctx, askAt: 9 }).count.at, 3);
});

test('chipOf: other steps keep their tone and a red chip\'s action stays neutral', () => {
  const cases = [
    [item(3, step('Queue', 'others', 'wait', 'Waiting on the dev env')), {}, ['wait', 'wait', 'Queued', 'the dev env', null]],
    [item(5, step('Watching', 'others', 'idle', 'Waiting on CI and reviewers · 1 PR open')), {}, ['watch', 'idle', 'Watching', 'CI and reviewers · 1 PR open', null]],
    [item(0, step('Idle', 'none', 'idle', 'Not started: pick repos, efforts and QA env')), { primary: primary('start', 'Start') }, ['idle', 'idle', 'Idle', 'Not started: pick repos, efforts and QA env', 'primary']],
    [item(2, step('Sign in', 'none', 'fail', 'Sign in again, then resume')), { primary: primary('signin-resume', 'Sign in & resume') }, ['stop', 'fail', 'Signed out', 'during Implement', 'quiet']],
    [item(4, step('Review', 'you', 'you', 'Send round 2'), { ticket: { review: { round: 2, drafts: 3, submitted: 'x' } } }), { primary: primary('send-round', 'Send round 2') }, ['drafts', 'you', '3 comments', 'for round 2', 'primary']],
    [item(4, step('Review', 'you', 'wait', 'Unblock'), { asks: [ask('blocked', 'the hook refused the push')] }), {}, ['turn', 'wait', 'Blocked', 'the hook refused the push', 'primary']],
    [item(5, step('Decide', 'you', 'you', 'Merge api#41 and web#88'), { asks: [ask('merge', 'Merge api#41 and web#88')] }), {}, ['turn', 'you', 'Decide', 'Merge api#41 and web#88', 'primary']],
    [item(5, step('Blocked', 'you', 'wait', 'Unblock'), { asks: [ask('blocked', 'Merge stopped: CI failed on api#41 (test)', { id: 'merge:PROJ-412', askedBy: 'merge run' })] }), {}, ['turn', 'wait', 'Blocked', 'Merge stopped: CI failed on api#41 (test)', 'primary']],
    [item(5, step('Done', 'none', 'done', 'All PRs merged or closed'), { kind: 'review' }), { primary: primary('review-cleanup', 'Clean up…') }, ['done', 'done', 'Done', '', 'quiet']],
    [item(5, step('Done', 'none', 'done', 'Approved: clean up when ready'), { kind: 'review' }), { primary: primary('review-cleanup', 'Clean up…') }, ['done', 'done', 'Approved', '', 'quiet']],
    [item(5, step('Done', 'none', 'done', 'Approved: clean up when ready'), { kind: 'review' }), {}, ['done', 'done', 'Approved', '', null]],
    [item(5, step('Watching', 'others', 'idle', 'Watching 1 PR until it merges'), { kind: 'review' }), {}, ['watch', 'idle', 'Watching', 'Watching 1 PR until it merges', null]],
    [item(5, step('Watching', 'others', 'idle', 'Waiting: author answers your review', 'publish-kept'), { kind: 'review' }), { primary: primary('publish-kept', 'Submit 3 left out…') }, ['watch', 'idle', 'Watching', 'author answers your review', 'quiet']],
    [item(5, step('Review', 'you', 'you', 'Review 2 drafts, then submit', 'publish'), { kind: 'review' }), { primary: primary('publish', 'Submit 2 to GitHub…') }, ['turn', 'you', 'Review', 'Review 2 drafts, then submit', 'primary']],
  ];
  for (const [it, ctx, want] of cases) {
    const c = u.chipOf(it, { now: NOW, ...ctx });
    assert.deepStrictEqual([c.state, c.tone, c.word, c.detail, c.action && c.action.kind], want, want[2]);
  }
});

test('chipOf: a PR that can merge says its step\'s word; "Merge stopped" only where a merge run stopped', () => {
  const S = require('../web/steputil.js');
  const of = asks => { const it = item(5, null, { asks }); it.step = S.stepOf(it, {}); const c = u.chipOf(it, { now: NOW }); return [it.step.word, c.word, c.detail]; };
  assert.deepStrictEqual(of([ask('merge', 'Merge api#41 and web#88')]), ['Decide', 'Decide', 'Merge api#41 and web#88']);
  assert.deepStrictEqual(of([ask('blocked', 'Merge stopped: CI failed on api#41 (test)', { id: 'merge:PROJ-412', askedBy: 'merge run' })]), ['Blocked', 'Blocked', 'Merge stopped: CI failed on api#41 (test)']);
});

test('chipOf: the step\'s primary rides the chip in every state, and wins over an ask', () => {
  const send = primary('send-round', 'Send round 3 to agent · 2', 'Sends the drafts');
  const cases = [
    ['working', item(4, step('Working', 'agent', 'work', 'Agent: addressing your review')), 'work', 'terminal'],
    ['queued', item(3, step('Queue', 'others', 'wait', 'Waiting on the dev env')), 'wait', 'primary'],
    ['watching', item(5, step('Watching', 'others', 'idle', 'Waiting on CI')), 'watch', 'primary'],
    ['asked', item(4, step('Review', 'you', 'you', 'Your turn'), { asks: [ask('question', 'Retry 503 too?')] }), 'turn', 'primary'],
  ];
  for (const [name, it, state, target] of cases) {
    const c = u.chipOf(it, { now: NOW, primary: send });
    assert.deepStrictEqual([c.state, c.action && c.action.label, c.action && c.action.kind, c.action && c.action.own, c.target.kind], [state, send.label, 'primary', true, target], name);
  }
  const working = u.chipOf(cases[0][1], { now: NOW, primary: send });
  assert.strictEqual(working.tip, 'Working: addressing your review');
  assert.strictEqual(u.chipOf(cases[3][1], { now: NOW }).target.kind, 'ask');
});

test('the drafts chip counts the comments Send round sends, its one number (r29), the drafts left out in its tooltip alone (A2-17)', () => {
  const review = { review: { round: 9, drafts: 21, submitted: 'x' } };
  const at = going => u.chipOf(item(4, step('Review', 'you', 'you', 'Send round 9'), { ticket: review, ...(going ? { draftsGoing: going } : {}) }), { now: NOW, primary: primary('send-round', 'Send round 9') });
  const cases = [
    ['1 of 21 left out', { all: 20, again: 0, out: 1 }, ['20 comments', 'for round 9', '20 comments for round 9 · 1 left out']],
    ['none left out', { all: 21, again: 0, out: 0 }, ['21 comments', 'for round 9', '21 comments for round 9']],
    ['open comments ride along: counted, the button\'s number', { all: 25, again: 5, out: 1 }, ['25 comments', 'for round 9', '25 comments for round 9 · 1 left out']],
    ['one', { all: 1, again: 0, out: 0 }, ['1 comment', 'for round 9', '1 comment for round 9']],
    ['open comments alone, no draft: no round to send, the round answered', { all: 5, again: 5, out: 0 }, ['Round 8 answered', '', 'Round 8 answered']],
    ['not read yet: the server\'s count', null, ['21 comments', 'for round 9', '21 comments for round 9']],
  ];
  for (const [name, going, want] of cases) { const c = at(going); assert.deepStrictEqual([c.word, c.detail, c.tip], want, name); }
  assert.ok(!/left out/.test(JSON.stringify(at({ all: 21, again: 0, out: 0 }))), 'none left out: no "left out" anywhere');
});

test('the key is dropped from the front of an ask only where a separator follows it (r14fable-3)', () => {
  const cases = [
    ["PROJ-7's new alert fires twice. Keep both?", "PROJ-7's new alert fires twice. Keep both?"],
    ['PROJ-7: Retry 503 too?', 'Retry 503 too?'],
    ['PROJ-7 · Retry 503 too?', 'Retry 503 too?'],
    ['PROJ-7 - Retry 503 too?', 'Retry 503 too?'],
    ['PROJ-77 is red again', 'PROJ-77 is red again'],
  ];
  for (const [title, want] of cases) assert.strictEqual(u.askLong(title, 'PROJ-7'), want, title);
});

test('tip: the chip\'s own words in full and nothing else; each control tells what it does itself', () => {
  const tip = name => { const [it, ctx] = STATES[name]; return u.chipOf(it, { now: NOW, ...ctx }).tip; };
  assert.strictEqual(tip('work'), 'Working: writing upload/retry.go');
  assert.strictEqual(tip('drafts'), '3 drafts to submit');
  assert.strictEqual(tip('ci'), 'CI failing: checks on api#431');
  assert.strictEqual(tip('multi'), 'Decisions: on the brief');
  const [it, ctx] = STATES.stop;
  assert.strictEqual(u.chipOf(it, { now: NOW, ...ctx, activity: { exitCode: 1, exitReason: 'out of memory' } }).tip, 'Agent stopped: during Implement · exit 1 (out of memory)');
});

test('a stopped agent Resume cannot continue: the chip says why, as Home\'s row does, its reason in the tip', () => {
  const [it, ctx] = STATES.stop;
  const H = require('../web/homeutil.js');
  const cases = [
    // [resumeCant, resumeWhy, the chip's word and detail, its tip]
    ['no-directory', "the conversation's directory, /ws/PROJ-412/api, is gone", ["Can't resume", 'directory gone · during Implement'],
      "Can't resume: directory gone · during Implement (the conversation's directory, /ws/PROJ-412/api, is gone)"],
    ['no-session', 'claude never wrote that conversation', ["Can't resume", 'no conversation · during Implement'],
      "Can't resume: no conversation · during Implement (claude never wrote that conversation)"],
    ['', '', ['Agent stopped', 'during Implement · exit 1'], 'Agent stopped: during Implement · exit 1'],
  ];
  for (const [cant, why, words, tip] of cases) {
    const t = { ...it, ticket: { key: 'PROJ-412', resumeCant: cant, resumeWhy: why } };
    const c = u.chipOf(t, { now: NOW, ...ctx, primary: cant ? primary('start', 'Start session…') : ctx.primary });
    assert.deepStrictEqual([c.state, c.tone, c.word, c.detail, c.tip, c.action && c.action.label], ['stop', 'fail', ...words, tip, cant ? 'Start session…' : 'Resume'], cant || 'none');
    if (!cant) continue;
    const home = H.stoppedWords({ ...t, step: { ...t.step, primary: 'start' } });
    assert.strictEqual(`${c.word} · ${c.detail}`, home.text, 'the same words as Home\'s row');
    assert.strictEqual(c.why, home.why, 'the same reason as Home\'s tip');
  }
});

test('several asks: the word names the kind and counts nothing, the stepper counts the asks', () => {
  const two = [ask('decision', 'Answer session 1\'s gate questions'), ask('decision', 'Answer session 2\'s gate questions')];
  const it = item(0, step('Decide', 'you', 'you', 'Decide'), { asks: two });
  const at = i => { const c = u.chipOf(it, { now: NOW, askAt: i }); return [c.word, c.detail, c.count]; };
  assert.deepStrictEqual(at(0), ['Decision', 'Answer session 1\'s gate questions', { at: 1, of: 2 }]);
  assert.deepStrictEqual(at(1), ['Decision', 'Answer session 2\'s gate questions', { at: 2, of: 2 }]);
  const one = u.chipOf(item(0, step('Decide', 'you', 'you', 'Decide'), { asks: [two[0]] }), { now: NOW });
  assert.deepStrictEqual([one.word, one.count], ['1 decision', null]);
  const mixed = item(4, step('Review', 'you', 'you', 'Publish 3 drafts'), { kind: 'review', asks: [ask('drafts', '3 drafts to submit'), ask('turn', 'Reply to session 2')] });
  assert.deepStrictEqual([u.chipOf(mixed, { now: NOW }).word, u.chipOf(mixed, { now: NOW }).detail, u.chipOf(mixed, { now: NOW }).nosep], ['Drafts', '3 to submit', false]);
  assert.deepStrictEqual([u.chipOf(mixed, { now: NOW, askAt: 1 }).word, u.chipOf(mixed, { now: NOW, askAt: 1 }).detail], ['Your turn', 'Reply to session 2']);
});

test('stepAsk: back and next go round at both ends and stay in bounds', () => {
  const cases = [
    [[0, 2, 1], 1], [[1, 2, 1], 0], [[0, 2, -1], 1], [[1, 2, -1], 0],
    [[0, 3, -1], 2], [[2, 3, 1], 0], [[1, 3, 1], 2], [[1, 3, -1], 0],
    [[9, 3, 1], 0], [[-4, 3, -1], 2], [[0, 1, 1], 0], [[0, 0, -1], 0], [[2, 1, -1], 0],
  ];
  for (const [args, want] of cases) assert.strictEqual(u.stepAsk(...args), want, JSON.stringify(args));
});

test('verb: a tile\'s segment is its verb, with the … of a dialog kept', () => {
  const cases = [
    ['Send round 2 to agent', 'Send round'], ['Start new session…', 'Start…'], ['Decide…', 'Decide…'], ['Reply…', 'Reply…'], ['Resume', 'Resume'],
    ['Review hand-off', 'Review hand-off'], ['Sign in & resume', 'Sign in'], ['Send 1 answer · 1 as recommended', 'Send 1 answer'], ['Open checks', 'Open checks'],
    ['Submit 2 to GitHub…', 'Submit…'], ['Clean up…', 'Clean up…'], ['Pull in latest main…', 'Pull…'],
  ];
  for (const [label, want] of cases) assert.strictEqual(u.verb(label), want, label);
});

test('html: one frame, the segment orange only when you act, grey when quiet or asked to step aside', () => {
  const draw = (name, opts) => { const [it, ctx] = STATES[name]; return u.html(u.chipOf(it, { now: NOW, ...ctx }), { icon, ...opts }); };
  assert.match(draw('work'), /^<span class="sc" data-chip="work" data-tone="work" role="button" tabindex="0" aria-label="Working: writing upload\/retry.go"><span class="ci"><span class="cdot pulse"><\/span><\/span><span class="cl"><span class="cw">Working<\/span><span class="cd">writing upload\/retry.go<\/span><span class="ct">4m<\/span><\/span><\/span>$/);
  assert.match(draw('turn'), /<button class="cseg go" data-chip-act title="Decide…">Decide…<\/button><\/span>$/);
  assert.match(draw('turn', { quiet: true }), /<button class="cseg q" data-chip-act/);
  assert.match(draw('turn', { seg: 'data-wh="primary"' }), /<button class="cseg go" data-chip-act data-wh="primary"/);
  assert.match(draw('pause'), /<span class="ci"><svg data-i="pause" width="12"><\/svg><\/span>.*<button class="cseg q" data-chip-act/);
  assert.match(draw('ci'), /data-tone="fail".*<svg data-i="x" width="13">.*class="cseg q"/);
  assert.match(draw('drafts'), /<span class="cd nosep">to submit<\/span>/);
  assert.match(draw('multi'), /<span class="cnav" role="group" aria-label="Ask 1 of 3"><button type="button" class="cnb" data-chip-step="-1" tabindex="-1" aria-label="Previous ask" title="Previous ask \(←\)"><svg data-i="chevron-left" width="12"><\/svg><\/button><span class="cn">1 of 3<\/span><button type="button" class="cnb" data-chip-step="1" tabindex="-1" aria-label="Next ask" title="Next ask \(→\)"><svg data-i="chevron-right" width="12"><\/svg><\/button><\/span><button class="cseg go"/);
  assert.doesNotMatch(draw('turn'), /cnav| title="[^"]*" aria-label/);
  // brief, for a card that lists the asks itself: the state and the segment, no ask said twice
  assert.match(draw('multi', { full: true, brief: true }), /^<span class="sc full brief has-seg" data-chip="multi" data-tone="you" role="button" tabindex="0" aria-label="3 asks"><span class="ci"><span class="cdot"><\/span><\/span><span class="cl"><span class="cw">3 asks<\/span><\/span><span class="csp"><\/span><button class="cseg go"/);
  assert.match(draw('turn', { brief: true }), /<span class="cl"><span class="cw">2 decisions<\/span><\/span><button/);
  assert.match(draw('turn', { label: u.verb }), />Decide…<\/button>/);
  assert.match(draw('done', { full: true }), /^<span class="sc full has-seg".*<span class="csp"><\/span><button class="cseg q"/);
  assert.match(u.html(u.chipOf(item(0, step('Decide', 'you', 'you', ''), { asks: [ask('question', '<b>&"')] }), { now: NOW }), { icon }), /<span class="cd">&lt;b&gt;&amp;&quot;<\/span>/);
});

test('age: now, minutes, hours, days; nothing for no date', () => {
  const cases = [[0, 'now'], [4, '4m'], [59, '59m'], [60, '1h'], [47 * 60, '47h'], [48 * 60, '2d'], [9 * 1440, '9d']];
  for (const [min, want] of cases) assert.strictEqual(u.age(ago(min), NOW), want, want);
  assert.strictEqual(u.age('', NOW), '');
  assert.strictEqual(u.age('never', NOW), '');
});

test('chipOf: an approved review space is a green Approved chip whose quiet segment cleans up (D38)', () => {
  const it = item(5, step('Done', 'none', 'done', 'Approved: clean up when ready', 'review-cleanup'), { kind: 'review' });
  const c = u.chipOf(it, { now: NOW, primary: primary('review-cleanup', 'Clean up…') });
  assert.deepStrictEqual([c.state, c.tone, c.icon, c.word, c.action, c.target], ['done', 'done', 'check', 'Approved', { id: 'review-cleanup', label: 'Clean up…', kind: 'quiet', tip: '', disabled: false, own: true }, { kind: 'primary' }]);
  assert.match(u.html(c), /data-chip="done" data-tone="done".*<span class="cw">Approved<\/span>.*<button class="cseg q" data-chip-act[^>]*>Clean up…<\/button>/);
});

test('afar: from a card, a primary that answers, sends, publishes or commits becomes a go-to; safe ones stay', () => {
  const gate = ask('gate', 'on the plan', { questions: [{ id: '1', text: 'Scope' }] });
  const you = (asks = []) => item(1, step('Decide', 'you', 'you', 'Decide'), { asks });
  const watching = item(5, step('Watching', 'others', 'idle', 'Waiting on CI'));
  const stopped = item(2, step('Stopped', 'none', 'fail', 'Resume the agent'));
  const cases = [
    ['answers with their decision ask', you([ask('turn', 'Your turn'), gate]), primary('plan-answers', 'Send 1 answer · 1 as recommended', 'the agent revises the plan'), ['Decide…', 'ask', 'gate']],
    ['answers, no ask to go to', you(), primary('plan-answers', 'Send 2 answers'), ['Decide…', 'spot', 'plan']],
    ['a round', you(), primary('send-round', 'Send round 2 to agent · 3'), ['Review drafts', 'spot', 'comments']],
    ['a publish', you(), primary('publish-gh', 'Publish 2 comments on 1 PR'), ['Review drafts', 'spot', 'comments']],
    ['an approve that commits', you(), primary('approve', 'Approve: commit, push, 2 draft PRs'), ['Review…', 'spot', 'rounds']],
    ['a merge', watching, primary('merge-run', 'Merge 3 in order'), ['Open PRs', 'spot', 'prs']],
    ['a push', watching, primary('push-fix', 'Push fix to api#431'), ['Open PRs', 'spot', 'prs']],
    ['a primary it does not know', watching, primary('some-new-send', 'Send it all'), ['Open', 'spot', 'workspace']],
    ['resume', stopped, primary('resume', 'Resume'), ['Resume', 'primary', undefined]],
    ['continue', item(2, step('Paused', 'none', 'idle', 'Paused by you')), primary('stop-pending', 'Continue'), ['Continue', 'primary', undefined]],
    ['clean up, a dialog', item(5, step('Done', 'none', 'done', 'Approved: clean up when ready'), { kind: 'review' }), primary('review-cleanup', 'Clean up…'), ['Clean up…', 'primary', undefined]],
    ['the hand-off, which only opens', you([ask('handoff', 'Hand-off ready')]), primary('answer-ask', 'Review hand-off'), ['Review hand-off', 'primary', undefined]],
  ];
  for (const [name, it, p, want] of cases) {
    const c = u.afar(u.chipOf(it, { now: NOW, primary: p }), it);
    assert.deepStrictEqual([c.action.label, c.target.kind, c.target.spot || (c.target.ask && c.target.ask.kind)], want, name);
    assert.strictEqual(!!c.action.own, want[1] === 'primary', name);
  }
  const far = u.afar(u.chipOf(cases[0][1], { now: NOW, primary: cases[0][2] }), cases[0][1]);
  assert.deepStrictEqual([far.word, far.count, far.action.kind, far.action.disabled], ['Your turn', { at: 1, of: 2 }, 'primary', false]);
  assert.match(far.action.tip, /nothing is sent from here \(Send 1 answer · 1 as recommended\)/);
  for (const [it, ctx] of [STATES.ci, STATES.done, STATES.work, STATES.idle]) { const c = u.chipOf(it, { now: NOW, ...ctx }); assert.strictEqual(u.afar(c, it), c); }
  const asked = u.chipOf(you([ask('question', 'Retry 503 too?')]), { now: NOW });
  assert.strictEqual(u.afar(asked, {}), asked);
});

test('html: the card\'s row shows a segment\'s short form and keeps the whole label in its tooltip', () => {
  const it = item(2, step('Stopped', 'none', 'fail', 'Resume the agent'));
  const c = u.chipOf(it, { now: NOW, primary: primary('resume-watch', 'Resume watching · reads the PRs again', 'Watches the PRs again') });
  assert.match(u.html(c, { full: true, icon }), /title="Resume watching · reads the PRs again: Watches the PRs again">Resume watching<\/button>/);
  assert.match(u.html(c, { icon }), /title="Watches the PRs again">Resume watching · reads the PRs again<\/button>/);
  assert.strictEqual(u.short('Send 1 answer · 1 as recommended'), 'Send 1 answer');
  assert.strictEqual(u.short('Resume'), 'Resume');
});

test('a ticket with no agent yet says so, grey, with Start as its segment', () => {
  const chip = u.chipOf(item(1, step('No agent yet', 'none', 'idle', 'Start picks repos, efforts and QA env', 'start')), { primary: { id: 'start', label: 'Start', consequence: 'Pick repos, efforts and QA env' } });
  assert.deepStrictEqual([chip.state, chip.tone, chip.word, chip.action.label], ['idle', 'idle', 'No agent yet', 'Start']);
});

test('an answered round counts the files changed since it, once read, never the whole change', () => {
  const ticket = { review: { round: 3, submitted: '2026-01-01T00:00:00Z', drafts: 0, open: 0 } };
  const chipOf = over => u.chipOf(item(4, step('Review', 'you', 'you', 'Review the hand-off'), { changed: 8, ticket, ...over }), {});
  assert.deepStrictEqual([chipOf({}).word, chipOf({}).detail], ['Round 2 answered', ''], 'not read yet: no count rather than the whole change\'s');
  assert.strictEqual(chipOf({ sinceRound: { n: 2, files: 1 } }).detail, '1 file');
  assert.strictEqual(chipOf({ sinceRound: { n: 1, files: 5 } }).detail, '', 'another round\'s count is not this one\'s');
});

test('a decision ask counts once: the word has the count, the detail is the question alone', () => {
  const gate = { id: 'g', kind: 'decision', state: 'open', title: '2 decisions: Which store keeps the cursor?', questions: [{}, {}] };
  const chip = u.chipOf(item(2, step('Decide', 'you', 'you', 'Decide the plan'), { asks: [gate] }), {});
  assert.deepStrictEqual([chip.word, chip.detail], ['2 decisions', 'Which store keeps the cursor?']);
});

test('an approved round reads approved, not answered', () => {
  const ticket = { review: { round: 42, submitted: '2026-01-01T00:00:00Z', drafts: 0, open: 0, verdict: 'approved' } };
  assert.strictEqual(u.chipOf(item(4, step('Review', 'you', 'you', 'Review the hand-off'), { ticket }), {}).word, 'Round 41 approved');
});

test('askLine: the chip says what is asked, not the paragraph before it', () => {
  const cases = [
    [['PROJ-15 round 1 is done and the tests pass. I found two ways to page the list. Should I use a cursor or an offset?', 'PROJ-15', 'question'], 'Should I use a cursor or an offset?'],
    [['PROJ-15: retry 503 as well?', 'PROJ-15', 'question'], 'Retry 503 as well?'],
    [['Retry 503 as well?', 'PROJ-15', 'question'], 'Retry 503 as well?'],
    [['Which one? I prefer the cursor.', 'PROJ-15', 'poll'], 'Which one?'],
    [['The build broke. Pick a fix below.', 'PROJ-15', 'question'], 'Pick a fix below.'],
    [['PROJ-15 answer session 1\'s gate questions. Two are open.', 'PROJ-15', 'decision'], 'Answer session 1\'s gate questions. Two are open.'],
    [['PROJ-151 needs a reply', 'PROJ-15', 'turn'], 'PROJ-151 needs a reply'],
    [['PROJ-15\'s new alert, "site refused", fires on every retry. Should it page?', 'PROJ-15', 'question'], 'Should it page?'],
    [['2 decisions: PROJ-15 pass 5 found two ways. The first keeps the cache. Which do you want?', 'PROJ-15', 'decision'], 'Which do you want?'],
    [['2 decisions · PROJ-15: pick the cache and the retry', 'PROJ-15', 'gate'], 'Pick the cache and the retry'],
    [['1 question: Retry 503 as well?', 'PROJ-15', 'question'], 'Retry 503 as well?'],
    [['PROJ-15', 'PROJ-15', 'question'], 'PROJ-15'],
    [['', 'PROJ-15', 'question'], ''],
  ];
  for (const [args, want] of cases) assert.strictEqual(u.askLine(...args), want, args[0]);
});

test('a long question on the chip: the ask as its detail, the whole of it in the tooltip', () => {
  const title = 'PROJ-15 round 1 is done. Should I use a cursor or an offset?';
  const item = { key: 'PROJ-15', kind: 'ticket', asks: [{ id: 'q1', kind: 'question', title, state: 'open' }], step: { word: 'Answer', actor: 'you', tone: 'you', next: '' } };
  const c = u.chipOf(item, {});
  assert.deepStrictEqual([c.word, c.detail, c.whole, c.tip], ['Question', 'Should I use a cursor or an offset?', title, 'Question: Round 1 is done. Should I use a cursor or an offset?'], 'the tooltip leaves out the key the header prints beside it');
  const short = u.chipOf({ ...item, asks: [{ id: 'q2', kind: 'question', title: 'Retry 503 as well?', state: 'open' }] }, {});
  assert.deepStrictEqual([short.detail, short.whole, short.tip], ['Retry 503 as well?', '', 'Question: Retry 503 as well?']);
});

test('after a round went out the chip words it as the queue has it, never answered before it was', () => {
  const at = (review, extra = {}) => u.chipOf({ path: '/w/P-2', key: 'P-2', kind: 'ticket', asks: [], stage: stage(4), step: step('Review', 'you', 'you'), ticket: { key: 'P-2', status: 'awaiting-review', review }, ...extra }, { now: NOW }).word;
  assert.strictEqual(at({ round: 3, submitted: 'x', queued: [2] }), 'Round 2 queued');
  assert.strictEqual(at({ round: 3, submitted: 'x', open: 9, lastOpen: 4 }), 'Round 2 answered · 4 still open', 'handed back to you: the round is answered (reviewutil.roundPhase), and the count is its own comments the agent left open');
  assert.strictEqual(at({ round: 3, submitted: 'x', open: 9 }), 'Round 2 answered', 'open comments of earlier rounds are Comments\' to count, not the chip\'s');
  assert.strictEqual(at({ round: 3, submitted: 'x' }), 'Round 2 answered');
});

test('askLong: the whole ask without its count and key, for a header with the room', () => {
  assert.strictEqual(u.askLong('2 decisions: PROJ-15 pass 5 found two ways. Which do you want?', 'PROJ-15'), 'Pass 5 found two ways. Which do you want?');
  assert.strictEqual(u.askLong('Retry 503 as well?', 'PROJ-15'), 'Retry 503 as well?');
  const keyed = [ // r14fable-3: a key that runs on into the sentence stays; one a separator follows goes
    ['PROJ-15\'s new alert fires on every retry. Should it page?', 'PROJ-15\'s new alert fires on every retry. Should it page?'],
    ['PROJ-15’s new alert fires. Should it page?', 'PROJ-15’s new alert fires. Should it page?'],
    ['PROJ-15 · the alert fires. Should it page?', 'The alert fires. Should it page?'],
    ['PROJ-15: the alert fires. Should it page?', 'The alert fires. Should it page?'],
    ['PROJ-15 the alert fires. Should it page?', 'The alert fires. Should it page?'],
  ];
  for (const [title, want] of keyed) assert.strictEqual(u.askLong(title, 'PROJ-15'), want, title);
  const it = { key: 'PROJ-15', step: { word: 'Decide', actor: 'you', tone: 'you', next: 'Decide' }, asks: [{ id: 'a', kind: 'decision', state: 'open', workspace: '/w', title: '2 decisions: PROJ-15 pass 5 found two ways. Which do you want?', questions: [{}, {}] }], path: '/w' };
  const chip = u.chipOf(it, {});
  assert.deepStrictEqual([chip.word, chip.detail, chip.long, chip.tip], ['2 decisions', 'Which do you want?', 'Pass 5 found two ways. Which do you want?', '2 decisions: Pass 5 found two ways. Which do you want?'], 'the tooltip says the count once');
});

test('a question whose words read as one shows without "Question" before it; the tooltip keeps the word', () => {
  const of = (kind, title) => u.chipOf(item(1, step('Answer', 'you', 'you', ''), { asks: [ask(kind, title)] }), {});
  const html = c => u.html(c, { icon: () => '' });
  const asked = of('question', 'R-04 is partial (QA 9): accept it or send it back?');
  assert.deepStrictEqual([asked.bare, asked.word, /class="cw"/.test(html(asked)), /class="cd lead">R-04 is partial/.test(html(asked)), asked.tip.startsWith('Question: R-04')], [true, 'Question', false, true, true]);
  assert.strictEqual(of('question', 'R-04: the export retries on a 503 is partial (QA 9)').bare, true, 'a criterion by its id');
  const plain = of('question', 'The agent asks a question');
  assert.deepStrictEqual([plain.bare, /class="cw">Question</.test(html(plain))], [false, true], 'words that do not ask keep the word');
  assert.strictEqual(!!of('decision', 'Which store?').bare, false, 'a decision keeps its word');
  assert.strictEqual(/class="cw"/.test(u.html(asked, { icon: () => '', brief: true })), true, 'with no detail shown the word stays');
});

test('place: the header chip at the line\'s true centre where it clears both groups by 16px, else in the middle of the free gap', () => {
  const line = { left: 0, width: 1000 };
  const TABLE = [
    ['short title: true centre', [line, 200, 900, 200], 400],
    ['the centre clears the left group by exactly 16px: still the centre', [line, 384, 900, 200], 400],
    ['a long title ends past the centre: the middle of the gap, equal sides', [line, 500, 900, 200], 600],
    ['the right group reaches past the centre: the middle of the gap', [line, 100, 580, 200], 240],
    ['a gap narrower than the chip: still centred in it, equal sides', [line, 500, 640, 200], 470],
    ['a line that starts off the window\'s left: its own coordinates', [{ left: 60, width: 1000 }, 260, 960, 200], 460],
  ];
  for (const [label, args, want] of TABLE) assert.strictEqual(u.place(...args), want, label);
  assert.strictEqual(u.CLEAR, 16);
});

test('an off primary says why as its tip, an on one what it does (r28)', () => {
  const it = { path: '/w/P-2', key: 'P-2', kind: 'ticket', asks: [], stage: stage(4), step: step('Review', 'you', 'you', 'Approve', 'approve') };
  for (const [disabled, want] of [
    ['', ['Commits each repo and opens draft PRs', false]],
    ['The agent is still on round 3 · you can approve when it answers', ['The agent is still on round 3 · you can approve when it answers', true]],
  ]) {
    const c = u.chipOf(it, { now: NOW, primary: { id: 'approve', label: 'Approve: commit, push, 2 draft PRs', consequence: 'Commits each repo and opens draft PRs', disabled } });
    assert.deepStrictEqual([c.action.tip, c.action.disabled], want, disabled || 'on');
  }
});
