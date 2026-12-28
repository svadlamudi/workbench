// Tests for web/steputil.js: the one "what's next" of a workspace (item.step), its words, who acts,
// the header primary that goes with it, the stepper that never goes backwards and the round numbers.
// Run with: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const u = require('../web/steputil.js');

const PATH = '/code/spaces/PROJ-12';
const ticket = (status, over = {}) => ({ key: 'PROJ-12', status, repos: [], ...over });
const item = (status, cur, over = {}) => ({ path: PATH, key: 'PROJ-12', kind: 'ticket', state: 'idle', asks: [], stage: { cur }, crew: {}, ticket: ticket(status, over.ticket), ...over, ...(over.ticket ? { ticket: ticket(status, over.ticket) } : {}) });
const ask = (kind, over = {}) => ({ id: 'a-' + kind, workspace: PATH, kind, title: 'Pick the cursor', state: 'open', ...over });
const cand = (id, over = {}) => ({ id, label: id, next: '', disabled: '', ...over });
const stepOf = (it, ...ids) => u.stepOf(it, { candidates: ids.map(id => (typeof id === 'string' ? cand(id) : id)) });
const brief = s => [s.word, s.actor, s.tone, s.primary];
const withPR = { repos: [{ name: 'api', pr: { url: 'https://example.test/acme/api/pull/7' } }] };

test('every step says one of the words, an actor and a tone', () => {
  const steps = [stepOf(item('research', 'research')), stepOf(item('merged', 'ship')), stepOf({}), u.stepOf(null, null)];
  for (const s of steps) {
    assert.ok(u.WORDS.includes(s.word) && u.ACTORS.includes(s.actor) && u.TONES.includes(s.tone), JSON.stringify(s));
    assert.deepStrictEqual(Object.keys(s), ['word', 'actor', 'count', 'tone', 'next', 'primary']);
  }
});

test('an ask decides the word, and the primary is one that acts on it', () => {
  const cases = new Map([
    ['turn', ['Reply', 'send-round']], ['waiting', ['Reply', 'plan-answers']], ['question', ['Answer', 'plan-answers']],
    ['gate', ['Decide', 'plan-answers']], ['decision', ['Decide', 'plan-answers']], ['handoff', ['Review', 'send-round']],
    ['signin', ['Sign in', 'answer-ask']], ['devenv-turn', ['Queue', 'devenv-turn']], ['inbox', ['Review', 'answer-ask']],
  ]);
  for (const [kind, [word, primary]] of cases) {
    const s = stepOf(item('awaiting-review', 'review', { asks: [ask(kind)] }), 'devenv-turn', 'plan-answers', 'send-round', 'approve', 'answer-ask');
    assert.deepStrictEqual(brief(s), [word, 'you', 'you', primary], kind);
    assert.strictEqual(s.count, 1);
  }
  const two = stepOf(item('implementing', 'implement', { asks: [ask('question'), ask('gate')] }));
  assert.deepStrictEqual([two.word, two.count, two.next, two.primary], ['Answer', 2, 'Pick the cursor', '']);
});

test('the Next sentence and the primary are about the same thing', () => {
  const handoff = item('awaiting-review', 'review', { asks: [ask('handoff', { title: 'Review hand-off' })], ticket: { review: { round: 2, drafts: 7, submitted: '2026-01-05T10:00:00Z' } } });
  const sending = stepOf(handoff, cand('send-round', { next: 'You: send round 2' }), 'approve', 'answer-ask');
  assert.deepStrictEqual([sending.primary, sending.next], ['send-round', 'Send round 2']);
  assert.strictEqual(stepOf(handoff, 'answer-ask').next, 'Send round 2 to the agent', 'the same step before the drafts are read here');
  const decide = stepOf(item('awaiting-review', 'review', { asks: [ask('handoff')] }), cand('handoff-decide', { next: 'You: decide R-04' }), 'answer-ask');
  assert.deepStrictEqual([decide.primary, decide.next], ['handoff-decide', 'Decide R-04']);
  const waiting = stepOf(item('implementing', 'implement', { asks: [ask('waiting', { title: 'Reply to the session' })] }), 'approve', 'answer-ask');
  assert.deepStrictEqual([waiting.word, waiting.primary, waiting.next], ['Reply', 'answer-ask', 'Reply to the session'], 'an agent at a prompt gets its button, never Approve');
});

test('Approve shows only at the approve step', () => {
  const answered = { review: { round: 3, drafts: 0, submitted: '2026-01-05T10:00:00Z' } };
  const ready = item('awaiting-review', 'review', { ticket: answered });
  assert.deepStrictEqual(brief(stepOf(ready, 'approve', 'answer-ask')), ['Review', 'you', 'you', 'approve']);
  const off = [
    item('research', 'research', { ticket: answered }), item('verifying', 'qa', { ticket: answered }),
    item('implementing', 'review', { ticket: answered }), item('awaiting-review', 'review', { ticket: { review: { round: 3, drafts: 2, submitted: 'x' } } }),
    item('awaiting-review', 'review', { ticket: { review: { round: 3, queued: [3], submitted: 'x' } } }),
    item('in-review', 'ship', { ticket: { ...answered, ...withPR } }), item('merged', 'ship', { ticket: answered }),
    item('awaiting-review', 'review', { ticket: answered, state: 'work' }), item('awaiting-review', 'review', { ticket: answered, parked: true, asks: [ask('waiting')] }),
  ];
  for (const it of off) assert.notStrictEqual(stepOf(it, 'approve').primary, 'approve', `${it.ticket.status} ${it.stage.cur} ${JSON.stringify(it.ticket.review)}`);
  assert.strictEqual(u.stepOf(ready, { candidates: [cand('approve')], sending: { round: 3 } }).primary, '', 'nor right after a round went out');
});

test('right after Send round the agent is picking it up: no primary flashes', () => {
  const s = u.stepOf(item('awaiting-review', 'review', { ticket: { review: { round: 3, submitted: 'x' } } }), { candidates: [cand('approve'), cand('answer-ask')], sending: { round: 2 } });
  assert.deepStrictEqual([...brief(s), s.next], ['Working', 'agent', 'work', '', 'Picking up round 2']);
});

test('no ask: the agent working, watching PRs, done, idle, parked, queue', () => {
  assert.deepStrictEqual(brief(stepOf(item('implementing', 'implement', { state: 'work' }), 'approve')), ['Working', 'agent', 'work', '']);
  assert.strictEqual(stepOf(item('implementing', 'implement', { state: 'work', crew: { pausing: true } })).next, 'Pausing after this step');
  const behind = stepOf(item('implementing', 'review', { state: 'work', ticket: { review: { round: 3, submitted: 'x', queued: [2] } } }));
  assert.deepStrictEqual([...brief(behind), behind.next], ['Working', 'agent', 'work', '', 'Round 2 goes when the agent is idle'], 'a round queued behind a working agent waits: it is not stuck');
  const ship = stepOf(item('in-review', 'ship', { ticket: withPR }));
  assert.deepStrictEqual([...brief(ship), ship.next], ['Watching', 'others', 'idle', '', 'Waiting on CI and reviewers · 1 PR open']);
  assert.deepStrictEqual(brief(stepOf(item('in-review', 'ship', { ticket: withPR }), 'merge-run')), ['Decide', 'you', 'you', 'merge-run']);
  assert.deepStrictEqual(brief(stepOf(item('implementing', 'implement'), 'merge-run', 'push-fix')), ['Idle', 'agent', 'idle', ''], 'ship primaries only at Ship');
  assert.deepStrictEqual([...brief(stepOf(item('merged', 'ship'), 'approve', 'send-round')), stepOf(item('merged', 'ship')).next], ['Done', 'none', 'done', '', 'Merged']);
  assert.deepStrictEqual(brief(stepOf(item('research', 'research', { parked: true }))), ['Parked', 'none', 'idle', '']);
  assert.deepStrictEqual(brief(stepOf(item('verifying', 'qa', { waitingOn: 'the dev env queue' }))), ['Queue', 'others', 'wait', '']);
  assert.deepStrictEqual(brief(stepOf(item('verifying', 'qa', { waitingOn: 'Jira' }))), ['Blocked', 'others', 'wait', '']);
  for (const it of [item('in-review', 'ship', { ticket: withPR }), item('research', 'research'), item('research', 'research', { parked: true })]) assert.ok(stepOf(it).next, 'every state has a Next');
});

test('parked wins: a parked workspace whose agent stopped is Parked, never Stopped; an ask or a working agent still shows', () => {
  const parked = over => item('in-review', 'review', { parked: true, ...over });
  for (const crew of [{ dead: true, session: 'PROJ-12-1' }, { pending: 'exited' }, { gone: true }, { stopped: 'PROJ-12-2', stoppedSession: 'PROJ-12-2' }]) {
    const st = stepOf(parked({ crew }), 'resume', 'start');
    assert.deepStrictEqual([st.word, st.actor, st.tone, st.primary], ['Parked', 'none', 'idle', ''], JSON.stringify(crew));
    assert.strictEqual(u.bucketOf({ ...parked({ crew }), step: st }), 'parked');
    assert.strictEqual(u.stateOfStep(st, parked({ crew })), 'idle', 'a grey avatar');
  }
  assert.strictEqual(stepOf(parked({ state: 'fail' })).word, 'Parked', 'a legacy failed state does not show through either');
  assert.strictEqual(stepOf(item('in-review', 'review', { crew: { dead: true, session: 'PROJ-12-1' } }), 'resume').word, 'Stopped', 'not parked: still Stopped');
  assert.strictEqual(stepOf(parked({ asks: [ask('question')] }), 'answer-ask').actor, 'you', 'an open ask of a parked one is still yours');
  assert.strictEqual(stepOf(parked({ state: 'work' })).word, 'Working', 'an agent at work again shows as working');
});

test('a stopped or dead agent is Stopped, a paused one Paused, one never started Idle with Start', () => {
  const dead = stepOf(item('implementing', 'implement', { crew: { dead: true, session: 'PROJ-12-1' }, asks: [ask('waiting')] }), 'resume', 'answer-ask');
  assert.deepStrictEqual([...brief(dead), dead.count, dead.next], ['Stopped', 'none', 'fail', 'resume', 0, 'Resume the agent']);
  assert.deepStrictEqual(brief(stepOf(item('implementing', 'implement', { crew: { dead: true, signIn: true } }), 'signin-resume', 'resume')), ['Sign in', 'none', 'fail', 'signin-resume']);
  const gone = stepOf(item('implementing', 'implement', { crew: { gone: true } }), 'resume');
  assert.deepStrictEqual([...brief(gone), gone.next], ['Stopped', 'none', 'fail', 'resume', 'Resume the agent']);
  assert.deepStrictEqual(brief(stepOf(item('research', 'research', { crew: { pending: 'none' } }), 'resume')), ['Stopped', 'none', 'fail', 'resume'], 'a session killed before its workspace came');
  assert.deepStrictEqual(brief(stepOf(item('todo', 'research', { crew: { pending: 'none' } }), 'start')), ['Idle', 'none', 'idle', 'start']);
  const paused = stepOf(item('implementing', 'implement', { crew: { paused: true }, asks: [ask('turn')] }), 'stop-pending', 'approve', 'answer-ask');
  assert.deepStrictEqual([...brief(paused), paused.count], ['Paused', 'none', 'idle', 'stop-pending', 0]);
  assert.strictEqual(stepOf(item('implementing', 'implement', { crew: { paused: true }, asks: [ask('gate')] }), 'stop-pending', 'plan-answers').word, 'Decide', 'a real question still asks');
  assert.strictEqual(stepOf(item('implementing', 'implement', { crew: { paused: true }, state: 'work' }), 'stop-pending').word, 'Working', 'a pause still pending');
});

test('a review space reads what reviewflow knows of it', () => {
  const rv = (review, over = {}) => ({ path: '/code/spaces/review-proj-9', key: 'PROJ-9', kind: 'review', state: 'idle', asks: [], review, ...over });
  assert.deepStrictEqual(brief(stepOf(rv({ loaded: false }))), ['Idle', 'none', 'idle', '']);
  assert.strictEqual(stepOf(rv({ loaded: false })).next, 'Reading the review…');
  assert.deepStrictEqual(brief(stepOf(rv({ cur: 'first', next: { actor: 'agent', text: 'Agent: reviewing 2 PRs' } }, { state: 'work' }))), ['Working', 'agent', 'work', '']);
  const yours = stepOf(rv({ cur: 'yours', next: { actor: 'you', text: 'You: review 3 drafts, then submit' } }), 'publish', 'answer-ask');
  assert.deepStrictEqual([...brief(yours), yours.count, yours.next], ['Review', 'you', 'you', 'publish', 1, 'Review 3 drafts, then submit']);
  assert.strictEqual(stepOf(rv({ cur: 'rereview', next: { actor: 'you', text: 'You: re-review api#7' } }), 'answer-ask').primary, 'answer-ask', 're-review has a button');
  assert.deepStrictEqual(brief(stepOf(rv({ cur: 'publish', next: { actor: 'others', text: 'Waiting: author answers your review' } }))), ['Watching', 'others', 'idle', '']);
  assert.deepStrictEqual(brief(stepOf(rv({ cur: 'approve', next: { actor: 'agent', text: 'Agent: watching 2 PRs' } }))), ['Watching', 'others', 'idle', '']);
  assert.deepStrictEqual(brief(stepOf(rv({ cur: 'approve', paused: true, next: { actor: 'you', text: 'You: resume watching' } }), 'resume-watch')), ['Paused', 'none', 'idle', 'resume-watch']);
  assert.deepStrictEqual(brief(stepOf(rv({ cur: 'approve', merged: true, next: { actor: 'you', text: 'You: clean up' } }))), ['Done', 'none', 'done', '']);
  const merged = stepOf(rv({ cur: 'approve', merged: true, next: { actor: 'you', text: 'You: clean up' } }), 'review-cleanup', 'answer-ask');
  assert.deepStrictEqual([...brief(merged), merged.count, merged.next], ['Done', 'none', 'done', 'review-cleanup', 0, 'All PRs merged or closed: clean up when ready'], 'a button, never an ask');
  const alone = stepOf(rv({ cur: 'approve', merged: true, cleansAlone: true }), 'review-cleanup');
  assert.deepStrictEqual([alone.primary, alone.next], ['', 'All PRs merged or closed: the watcher cleans this space up next']);
  const refused = stepOf(rv({ cur: 'approve', merged: true }, { asks: [ask('blocked', { title: 'Clean up of review-proj-9 stopped: review-proj-9-sh-1 is running sleep' })] }), cand('review-cleanup'), 'answer-ask');
  assert.deepStrictEqual([...brief(refused), refused.next], ['Blocked', 'you', 'wait', 'review-cleanup', 'Clean up of review-proj-9 stopped: review-proj-9-sh-1 is running sleep'], 'a refused clean up retries, never "Open the PRs"');
  assert.deepStrictEqual(brief(stepOf({ path: 'review-request:1', kind: 'review-request', asks: [] }, 'start-review')), ['Review', 'you', 'you', 'start-review']);
});

test('the chip, Approve and Submit review… read one state of the newest round (r32)', () => {
  const r = require('../web/reviewutil.js').reviewutil;
  const sent = { n: 1, verdict: 'changes', delivered: 'typed' }, approved = { n: 2, verdict: 'approve', delivered: 'typed' };
  // each: the ticket's status, its review summary, the rest of its inventory item, the review's rounds,
  // then the chip's note and the foot's reason without PRs (Approve) and with one open (Submit review…)
  for (const [name, status, review, over, rounds, want] of [
    ['the agent at work on round 1', 'implementing', { round: 2, submitted: 'x' }, {}, [sent],
      ['round 1 · agent working', 'The agent is still on round 1 · you can approve when it answers', 'The agent is still on round 1 · you can submit when it answers']],
    ['its session died on round 1', 'implementing', { round: 2, submitted: 'x' }, { state: 'fail' }, [sent],
      ['round 1 · agent stopped', 'The agent stopped before it answered round 1 · resume it, then approve once it answers', 'The agent stopped before it answered round 1 · resume it, then submit once it answers']],
    ['answered, nothing left open', 'awaiting-review', { round: 2, submitted: 'x' }, {}, [sent], ['round 1 answered', '', '']],
    ['answered with comments of its own left open (the chip said answered, Approve still on the round)', 'awaiting-review', { round: 2, submitted: 'x', open: 2, lastOpen: 2 }, {}, [sent],
      ['round 1 answered · 2 still open', '', '']],
    ['the newest round an approval, an older one with comments open (Submit review… said still on the older)', 'in-review', { round: 3, submitted: 'x', verdict: 'approved', open: 4 }, {}, [sent, approved],
      ['round 2 approved', 'Approved in round 2 · the agent is committing and opening the draft PRs', '']],
    ['a round queued', 'awaiting-review', { round: 2, submitted: 'x', queued: [2] }, {}, [sent, { n: 2, verdict: 'changes', queuedAt: 'x' }],
      ['round 2 queued', 'Round 2 has not reached the agent yet · it goes when the agent is idle', 'Round 2 has not reached the agent yet · it goes when the agent is idle']],
    // the chip said "waits on you" while the foot said the agent was still on the round (bgagent-turn):
    // both read roundNow, its waits included
    ['the agent at work on round 1, an ask of yours open', 'implementing', { round: 2, submitted: 'x' }, { asks: [{ id: 'q', state: 'open' }] }, [sent],
      ['round 1 · waits on you', 'Round 1 waits on you · answer the open ask, then approve once the agent answers', 'Round 1 waits on you · answer the open ask, then submit once the agent answers']],
  ]) {
    const it = { ...item(status, 'review', { ticket: { review } }), ...over };
    const foot = prs => r.reviewFoot({ ticket: true, status, prs, next: (review.round || 1) + 1, rounds, now: u.roundNow(it), queued: review.queued || [] }).why;
    assert.deepStrictEqual([u.reviewNote(it), foot(0), foot(1)], want, name);
  }
});

test('the stepper never goes backwards, and rounds are numbered by the last one sent', () => {
  const sent = { review: { round: 3, submitted: '2026-01-05T10:00:00Z' } };
  assert.strictEqual(u.stageCur(ticket('implementing', sent), 'implement'), 'review', 'the agent answering a round stays at Review');
  assert.strictEqual(u.stageCur(ticket('implementing', withPR), 'implement'), 'ship', 'PRs open stay at Ship');
  assert.strictEqual(u.stageCur(ticket('implementing'), 'implement'), 'implement');
  assert.strictEqual(u.stageCur(ticket('implementing', { ...sent, next: 'gate: plan' }), 'plan'), 'plan');
  assert.strictEqual(u.stageCur(ticket('merged', withPR), 'ship'), 'ship');
  assert.deepStrictEqual(u.roundsOf(ticket('x', sent)), { next: 3, sent: 2, queued: [], drafts: 0, open: 0, lastOpen: 0, verdict: '' });
  assert.deepStrictEqual([u.roundsOf(ticket('x')).sent, u.roundsOf(ticket('x', { review: { round: 4, queued: [4], submitted: 'x' } })).sent], [0, 4]);
  assert.strictEqual(u.reviewNote(item('implementing', 'review', { ticket: sent })), 'round 2 · agent working');
  assert.strictEqual(u.reviewNote(item('awaiting-review', 'review', { ticket: sent })), 'round 2 answered');
  assert.strictEqual(u.reviewNote({ ...item('implementing', 'review', { ticket: sent }), asks: [{ id: 'q', state: 'open' }] }), 'round 2 · waits on you', 'an open ask of yours: the round waits on you, whatever the agent does');
  assert.strictEqual(u.reviewNote({ ...item('implementing', 'review', { ticket: sent }), asks: [{ id: 'q', state: 'answered' }] }), 'round 2 · agent working');
  assert.strictEqual(u.reviewNote(item('awaiting-review', 'review', { ticket: { review: { round: 2, open: 15, drafts: 7, submitted: 'x' } } })), 'round 1 answered', 'the ticket is back with you: the word the chip and the Rounds pane use (reviewutil.roundPhase)');
  assert.strictEqual(u.reviewNote(item('awaiting-review', 'review', { ticket: { review: { round: 2, open: 15, drafts: 7, lastOpen: 5, submitted: 'x' } } })), 'round 1 answered · 5 still open', 'its own comments the agent left open, not the ticket\'s');
  assert.strictEqual(u.reviewNote({ ...item('implementing', 'review', { ticket: sent }), state: 'fail' }), 'round 2 · agent stopped', 'a dead session is no agent at work');
  assert.strictEqual(u.reviewNote(item('awaiting-review', 'review', { ticket: { review: { round: 4, queued: [4], submitted: 'x' } } })), 'round 4 queued');
  assert.strictEqual(u.reviewNote(item('awaiting-review', 'review', { ticket: { review: { round: 42, submitted: 'x', verdict: 'approved' } } })), 'round 41 approved', 'an approval is no answer of the agent');
  assert.strictEqual(u.reviewNote(item('awaiting-review', 'review', { ticket: { review: { round: 6, sent: 4, submitted: 'x' } } })), 'round 4 answered', 'a round file on disk pushed the next number on: the last round sent keeps its own');
  assert.strictEqual(u.reviewNote(item('awaiting-review', 'review')), 'ready for you');
});

test('the legacy state, the Next line and the ask of a step', () => {
  const you = stepOf(item('awaiting-review', 'review'), 'answer-ask');
  assert.deepStrictEqual([u.stateOfStep(you), u.nextOfStep(you)], ['you', { actor: 'you', text: 'You: review hand-off' }]);
  const blocked = stepOf(item('implementing', 'implement', { asks: [ask('blocked')] }));
  assert.deepStrictEqual([blocked.word, blocked.tone, u.stateOfStep(blocked)], ['Blocked', 'wait', 'waitYou'], 'blocked on you: yellow dashed ring plus the orange badge');
  assert.strictEqual(u.stateOfStep(stepOf(item('in-review', 'ship', { ticket: withPR }))), 'idle', 'Watching is grey: only Blocked is the yellow dashed ring');
  assert.deepStrictEqual(u.nextOfStep(stepOf(item('implementing', 'implement', { crew: { gone: true } }))), { actor: 'stopped', text: 'Stopped: resume the agent' });
  assert.deepStrictEqual(u.nextOfStep(stepOf(item('implementing', 'implement', { state: 'work' }))), { actor: 'agent', text: 'Agent: implement + test' });
  const a = u.stepAsk(item('awaiting-review', 'review'), you);
  assert.deepStrictEqual([a.id, a.workspace, a.key, a.kind, a.title, a.source, u.isStepAsk(a)], ['step:' + PATH, PATH, 'PROJ-12', 'primary', 'Review hand-off', 'step', true]);
});

const bucketItem = (over = {}) => ({ path: '/w', asks: [], ...over });
const stepped = (actor, tone, over = {}) => bucketItem({ step: { actor, tone }, ...over });

test('bucketOf: every state lands in exactly one bucket, and stopped is its own', () => {
  const cases = [
    [stepped('you', 'you'), 'you'], [stepped('you', 'wait'), 'you'], [stepped('none', 'fail'), 'stopped'], [stepped('agent', 'work'), 'working'],
    [stepped('others', 'wait'), 'waiting'], [stepped('others', 'idle'), 'waiting'], [stepped('none', 'idle'), 'idle'], [stepped('none', 'done'), 'parked'],
    [stepped('none', 'idle', { parked: true }), 'parked'], [stepped('others', 'idle', { hidden: true }), 'parked'],
    [bucketItem({ state: 'fail' }), 'stopped'], [bucketItem({ state: 'you' }), 'you'], [bucketItem({ state: 'waitYou' }), 'you'], [bucketItem({ state: 'work' }), 'working'],
    [bucketItem({ state: 'wait' }), 'waiting'], [bucketItem({ state: 'done' }), 'parked'], [bucketItem({ state: 'idle' }), 'idle'], [bucketItem(), 'idle'], [null, 'idle'],
  ];
  const ids = u.BUCKETS.map(b => b[0]);
  assert.deepStrictEqual(ids, ['you', 'stopped', 'working', 'waiting', 'idle', 'parked']);
  assert.deepStrictEqual(u.BUCKETS.find(b => b[0] === 'stopped'), ['stopped', 'Stopped', 'fail']);
  for (const [it, want] of cases) assert.strictEqual(u.bucketOf(it), want, JSON.stringify(it));
  const stopped = stepped('none', 'fail');
  assert.notStrictEqual(u.bucketOf(stopped), 'you', 'a stopped agent is not an ask of yours');
  assert.notStrictEqual(u.bucketOf(stopped), 'idle', 'nor is it idle');
});

test('bucketOf: precedence when a workspace is several things at once (D40)', () => {
  const ask = { id: 'a', kind: 'waiting', state: 'open' };
  assert.strictEqual(u.bucketOf(stepped('none', 'fail', { asks: [ask] })), 'stopped', 'a stopped agent is Stopped even with an ask open: Resume is the action (N-M1)');
  assert.deepStrictEqual([u.needsYou(stepped('none', 'fail', { asks: [ask] })), u.needsYou(stepped('none', 'fail')), u.needsYou(stepped('you', 'you')), u.needsYou(stepped('agent', 'work'))], [true, false, true, false], 'and it still counts among what needs you');
  assert.strictEqual(u.bucketOf(stepped('agent', 'work', { asks: [ask] })), 'you', 'one session asks while another works: needs you');
  assert.strictEqual(u.bucketOf(stepped('agent', 'work', { asks: [{ ...ask, state: 'answered' }] })), 'working', 'an answered ask asks nothing');
  assert.strictEqual(u.bucketOf(stepped('none', 'fail', { parked: true })), 'parked', 'parked wins over a stopped agent: parking is what stopped it');
  assert.strictEqual(u.bucketOf(stepped('agent', 'work', { parked: true })), 'working');
  assert.strictEqual(u.bucketOf(stepped('you', 'you', { hidden: true })), 'you', 'hidden still needs you');
  assert.strictEqual(u.bucketOf(stepped('others', 'wait', { parked: true })), 'parked', 'parked leads a wait on others');
  // the step is the aggregate of the sessions (sessutil.lift): one asking session makes it yours
  const S = require('../web/sessutil.js');
  const resting = { word: 'Idle', actor: 'none', tone: 'idle', next: '', count: 0, primary: '' };
  const lifted = S.lift(resting, S.summary({ path: '/w', step: resting, asks: [{ id: 'q', kind: 'waiting', state: 'open', session: 's1', title: 'Pick one' }],
    sessions: [{ id: 's1', agent: 'claude', state: 'waiting' }, { id: 's2', agent: 'claude', state: 'working' }] }, {}));
  assert.strictEqual(u.bucketOf({ path: '/w', step: lifted, asks: [] }), 'you', 'two sessions, one asks and one works: the workspace needs you');
});

test('bucketOf: parking you chose leads a stopped agent and a wait; parking by age never hides a wait or a stop', () => {
  const lane = l => ({ card: { lane: l } });
  const cases = [
    [stepped('none', 'fail', lane('parked')), 'parked'], [stepped('others', 'idle', lane('parked')), 'parked'],
    [stepped('none', 'fail', { ...lane('in-progress'), parked: true }), 'stopped'], [stepped('others', 'idle', { ...lane('in-review'), parked: true }), 'waiting'],
    [stepped('none', 'idle', { ...lane('todo'), parked: true }), 'parked'], [stepped('none', 'idle', lane('todo')), 'idle'],
    [stepped('none', 'idle', { agentWorking: true }), 'working'], [stepped('agent', 'work', lane('parked')), 'working'],
  ];
  for (const [it, want] of cases) assert.strictEqual(u.bucketOf(it), want, JSON.stringify(it));
});

test('needing: the badge counts the places with an ask, each question once, and its tip says the asks', () => {
  const a = (id, workspace, over = {}) => ({ id, workspace, kind: 'question', state: 'open', ...over });
  const asks = [a('q1', '/a', { source: 'asks' }), a('derived:gate:/a', '/a', { kind: 'gate', source: 'derived' }), a('t1', '/a', { kind: 'turn' }), a('q2', '/b'), a('rv', ''), a('old', '/c', { state: 'answered' })];
  assert.deepStrictEqual(u.dedupeAsks(asks, []).map(x => x.id), ['q1', 't1', 'q2', 'rv']);
  assert.deepStrictEqual(u.needing(asks, []), { n: 3, asks: 4, workspaces: 2, loose: 1, tip: '3 asks in 2 workspaces · 1 ask not in a workspace' });
  assert.deepStrictEqual(u.needing([a('q', '/a')], []), { n: 1, asks: 1, workspaces: 1, loose: 0, tip: '1 ask in 1 workspace' });
  assert.deepStrictEqual(u.needing([a('rv', '')], []), { n: 1, asks: 1, workspaces: 0, loose: 1, tip: '1 ask not in a workspace' });
  assert.deepStrictEqual(u.needing([], []), { n: 0, asks: 0, workspaces: 0, loose: 0, tip: 'Nothing needs you' });
});

test('a merged ticket or an approved review: the work says so, and a turn that ended there is no ask (H62)', () => {
  const turn = ask('turn', { source: 'sessions', title: 'Finished its turn' });
  const shippedStage = { cur: '', steps: [{ id: 'ship', label: 'Ship', done: true }, { id: 'review', label: 'Review', done: true }] };
  const cases = [
    // [name, item, isShipped, step word, tone, asks dedupe keeps]
    ['merged status, turn ended', item('merged', 'ship', { asks: [turn] }), true, 'Done', 'done', 0],
    ['done status, turn ended', item('done', 'ship', { asks: [turn] }), true, 'Done', 'done', 0],
    ['every stage done, lane not yet merged', item('in-review', '', { asks: [turn], stage: shippedStage }), true, 'Done', 'done', 0],
    ['merged, a question the planner raised stays', item('merged', 'ship', { asks: [ask('question', { source: 'asks' })] }), true, 'Answer', 'you', 1],
    ['in review, turn ended: still yours', item('in-review', 'review', { asks: [turn] }), false, 'Reply', 'you', 1],
    ['review space with every stage done but no review read', { ...item('in-review', '', { asks: [turn], stage: shippedStage }), kind: 'review', ticket: null }, false, null, null, 1],
  ];
  for (const [name, it, shipped, word, tone, kept] of cases) {
    assert.strictEqual(u.isShipped(it), shipped, name);
    if (word) { const st = stepOf(it); assert.deepStrictEqual([st.word, st.tone], [word, tone], name); }
    assert.strictEqual(u.dedupeAsks(it.asks, [it]).length, kept, name);
  }
  // an approved or merged review space: its reviewer's ended turn is yielded, so Done, and no ask
  for (const review of [{ cur: 'approve', approved: true, loaded: true }, { cur: 'merge', merged: true, loaded: true }]) {
    const st = stepOf({ ...item('in-review', '', { asks: [turn] }), kind: 'review', ticket: null, review }, 'review-cleanup');
    assert.deepStrictEqual([st.word, st.tone, u.yielded(st).map(a => a.kind)], ['Done', 'done', ['turn']], JSON.stringify(review));
  }
});

test('an approved ticket not merged yet: a turn that ended there stays an ask and reads as the merge', () => {
  const turn = ask('turn', { source: 'sessions', title: 'Finished its turn' });
  const asked = ask('turn', { source: 'sessions', title: 'Finished its turn', message: 'Merged api. Should I also merge web?' });
  const merge = cand('merge-run', { label: 'Merge PR…' });
  const cases = [
    // [name, item, candidates, [word, actor, tone, primary], next, the turn's spot, stays an ask]
    ['ended turn, the PRs pane offers the merge', item('in-review', 'ship', { asks: [turn] }), [merge], ['Decide', 'you', 'you', 'merge-run'], 'Merge PR…', 'prs', true],
    ['ended turn, nothing to merge yet', item('in-review', 'ship', { asks: [turn] }), [], ['Reply', 'you', 'you', 'answer-ask'], 'Finished its turn', 'compose', true],
    ['a turn that asks a question stays a reply', item('in-review', 'ship', { asks: [asked] }), [merge], ['Reply', 'you', 'you', 'answer-ask'], 'Finished its turn', 'compose', true],
  ];
  for (const [name, it, cands, want, next, spot, kept] of cases) {
    const st = stepOf(it, ...cands, 'answer-ask');
    assert.deepStrictEqual([...brief(st), st.next], [...want, next], name);
    assert.strictEqual(u.askSpot(it.asks[0], { ...it, step: st }), spot, name);
    assert.strictEqual(u.yielded(st).length === 0 && u.dedupeAsks(it.asks, [{ ...it, step: st }]).length === 1, kept, name);
  }
  assert.deepStrictEqual([u.askLabel({ kind: 'merge' }), u.askLabel({ kind: 'turn' })], ['Merge PR…', 'Reply…']);
});

test('buckets: ordered lists, counts with the asks of no workspace, and the one line', () => {
  const items = [
    stepped('you', 'you', { path: '/a' }), stepped('none', 'fail', { path: '/b' }), stepped('none', 'fail', { path: '/c' }), stepped('agent', 'work', { path: '/d' }),
    stepped('others', 'idle', { path: '/e' }), stepped('none', 'idle', { path: '/f' }), stepped('none', 'idle', { path: '/g', parked: true }), stepped('you', 'you', { path: '/h', archived: true }),
  ];
  const b = u.buckets(items, [{ workspace: '/a' }, { workspace: '' }, { workspace: '', state: 'answered' }]);
  const paths = id => b[id].map(i => i.path);
  assert.deepStrictEqual(u.BUCKETS.map(([id]) => [id, paths(id)]), [['you', ['/a']], ['stopped', ['/b', '/c']], ['working', ['/d']], ['waiting', ['/e']], ['idle', ['/f']], ['parked', ['/g']]]);
  assert.deepStrictEqual(b.counts, { you: 2, stopped: 2, working: 1, waiting: 1, idle: 1, parked: 1 });
  assert.deepStrictEqual([b.loose.length, b.asks, b.line], [1, 2, '2 need you · 2 stopped · 1 working']);
  assert.strictEqual(u.bucketLine({ you: 1 }), '1 needs you');
  assert.strictEqual(u.bucketLine({ idle: 3 }), 'Nothing needs you');
  assert.strictEqual(u.bucketLine({}), 'No workspaces yet');
});

test('a review stage primary that applies makes the step yours; a primary steputil does not know is not placed', () => {
  const space = { path: '/code/spaces/review-proj-9', key: 'PROJ-9', kind: 'review', state: 'idle', asks: [], review: { cur: 'approve', loaded: true, next: { actor: 'others', text: 'Waiting on the author' } } };
  assert.deepStrictEqual(brief(stepOf(space, 'approve-gh')), ['Review', 'you', 'you', 'approve-gh']);
  assert.deepStrictEqual(brief(stepOf(space)), ['Watching', 'others', 'idle', '']);
  assert.deepStrictEqual([u.knows('approve'), u.knows('answer-ask'), u.knows('resume'), u.knows('a-slice-own')], [true, true, true, false]);
});

test('a reviewer idle at its prompt does not hide the review step', () => {
  const rv = (review, asks, over = {}) => ({ path: '/code/spaces/review-proj-9', key: 'PROJ-9', kind: 'review', state: 'you', asks, review, ...over });
  const walk = { cur: 'yours', next: { actor: 'you', text: 'You: review 4 drafts, then submit' } };
  for (const kind of ['turn', 'waiting', 'question', 'poll']) {
    const it = rv(walk, [ask(kind)]), s = stepOf(it, 'publish', 'answer-ask');
    assert.deepStrictEqual([...brief(s), s.next], ['Review', 'you', 'you', 'publish', 'Review 4 drafts, then submit'], kind);
    assert.deepStrictEqual(u.yielded(s).map(a => a.kind), [kind], 'the inventory drops the prompt');
  }
  const noDrafts = stepOf(rv({ cur: 'yours', next: { actor: 'you', text: 'You: walk the PRs' } }, [ask('turn')]), 'answer-ask');
  assert.deepStrictEqual([...brief(noDrafts), noDrafts.next], ['Review', 'you', 'you', 'answer-ask', 'Walk the PRs'], 'an ended turn is the first pass done');
  const asked = stepOf(rv({ cur: 'yours', next: { actor: 'you', text: 'You: walk the PRs' } }, [ask('question')]), 'answer-ask');
  assert.deepStrictEqual([asked.word, u.yielded(asked).length], ['Answer', 0], 'a question with no review primary is still yours to answer');
  const builder = stepOf(item('implementing', 'implement', { asks: [ask('turn')] }), 'answer-ask');
  assert.deepStrictEqual([builder.word, u.yielded(builder).length], ['Reply', 0], 'a ticket keeps its prompt');
});

test('a review space works only while its reviewer does', () => {
  const rv = (review, over = {}) => ({ path: '/code/spaces/review-proj-9', key: 'PROJ-9', kind: 'review', state: 'work', agentWorking: true, card: { status: 'working' }, asks: [], review, ...over });
  const approved = stepOf(rv({ cur: 'approve', working: false, next: { actor: 'others', text: 'Waiting: watching 1 PR until it merges' } }));
  assert.deepStrictEqual(brief(approved), ['Watching', 'others', 'idle', ''], 'a shell at work is not the review');
  assert.strictEqual(approved.next, 'Watching 1 PR until it merges', 'no agent is named when none runs');
  assert.strictEqual(stepOf(rv({ cur: 'first', working: true, next: { actor: 'agent', text: 'Agent: reviewing 1 PR' } })).word, 'Working');
});

test('once your review is out, a reviewer terminal merely waiting is not an ask of you', () => {
  const rv = (cur, kind) => ({ path: '/code/spaces/review-proj-9', key: 'PROJ-9', kind: 'review', state: 'idle', review: { cur, next: { actor: 'others', text: 'Waiting: author answers your review' } },
    asks: [ask(kind, { title: 'Answer review-proj-9-1' })] });
  for (const cur of ['publish', 'approve']) {
    const s = stepOf(rv(cur, 'waiting'), 'answer-ask');
    assert.deepStrictEqual([...brief(s), s.count, u.yielded(s).length], ['Watching', 'others', 'idle', '', 0, 1], cur);
  }
  assert.strictEqual(stepOf(rv('publish', 'question'), 'answer-ask').word, 'Answer', 'a real question still asks');
  assert.strictEqual(stepOf(rv('first', 'waiting'), 'answer-ask').word, 'Reply', 'before your review is out a prompt is yours');
});

test('Watching reads idle in the header: a grey Next line, yellow only for a real wait', () => {
  const watching = stepOf(item('in-review', 'ship', { ticket: withPR }));
  assert.deepStrictEqual([watching.word, u.nextOfStep(watching).actor], ['Watching', 'none']);
  const queued = stepOf(item('qa', 'qa', { waitingOn: 'the dev env queue' }));
  assert.deepStrictEqual([queued.tone, u.nextOfStep(queued).actor], ['wait', 'others']);
});

test('a space with no review read of it (the latest-main space) waits on no author', () => {
  const main = stepOf({ path: '/code/spaces/main', kind: 'review', state: 'idle', asks: [] });
  assert.deepStrictEqual([...brief(main), main.next], ['Idle', 'none', 'idle', '', '']);
});

test('one label per action and one spot per ask, whatever shows it', () => {
  const kinds = ['question', 'waiting', 'turn', 'gate', 'decision', 'handoff', 'review', 'qa', 'drafts', 'signin', 'mystery'];
  assert.deepStrictEqual(kinds.map(kind => u.askLabel({ kind })),
    ['Reply…', 'Reply…', 'Reply…', 'Decide…', 'Decide…', 'Review hand-off', 'Review hand-off', 'Review hand-off', 'Review drafts', 'Sign in', 'Open workspace']);
  assert.strictEqual(u.REVIEW_HANDOFF.label, 'Review hand-off');
  const ticket = { kind: 'ticket', stage: { cur: 'review' }, step: { actor: 'you' } };
  const spots = {
    question: 'compose', waiting: 'compose', turn: 'compose', poll: 'compose', gate: 'compose', decision: 'compose',
    handoff: 'handoff', qa: 'handoff', drafts: 'comments', signin: 'env', 'round-error': 'rounds', mystery: 'workspace',
  };
  for (const [kind, spot] of Object.entries(spots)) assert.strictEqual(u.askSpot({ kind }, ticket), spot, kind);
  // a decision goes to the plan only when the plan holds its questions; one asked at the agent's prompt goes to its terminal (D41)
  assert.strictEqual(u.askSpot({ kind: 'gate', questions: [{ id: 'q1' }] }, ticket), 'plan');
  assert.strictEqual(u.askSpot({ kind: 'decision', ref: 'D-2' }, ticket), 'plan');
  // a3-29: the Plan only while the plan of its workspace holds an open decision; unread, the old test
  for (const [ask, item, want] of [
    [{ kind: 'decision', options: ['A', 'B'] }, { ...ticket, planOpen: 0 }, 'compose'],
    [{ kind: 'decision', options: ['A', 'B'] }, { ...ticket, planOpen: 2 }, 'plan'],
    [{ kind: 'decision', options: ['A', 'B'] }, {}, 'plan'],
    [{ kind: 'gate', ref: 'D-3' }, { ...ticket, planOpen: 0 }, 'compose'],
    [{ kind: 'gate' }, { ...ticket, planOpen: 1 }, 'plan'],
  ]) assert.strictEqual(u.askSpot(ask, item), want, JSON.stringify([ask, item.planOpen]));
  assert.deepStrictEqual([u.atTerminal({ kind: 'decision', options: ['A', 'B'] }, { ...ticket, planOpen: 0 }), u.atTerminal({ kind: 'gate', ref: 'D-3' }, { ...ticket, planOpen: 0 })], [true, false],
    'atTerminal: a decision with no open one in the plan is at the prompt; one with a ref still answers where it points');
  assert.deepStrictEqual([{ kind: 'gate' }, { kind: 'turn' }, { kind: 'gate', questions: [{}] }, { kind: 'question', ref: 'R-1' }, { kind: 'question', id: 'handoff:PROJ-1' }, null].map(a => u.atTerminal(a, ticket)),
    [true, true, false, false, false, false], 'atTerminal: what the agent asks at its own prompt');
  assert.deepStrictEqual([{ detail: 'Keep the cursor opaque?\nmore' }, { title: 'Answer review-proj-20-1' }, {}].map(u.askWords),
    ['Keep the cursor opaque?', 'the agent asks in its terminal', 'the agent asks in its terminal'], 'askWords never names the session');
  assert.strictEqual(u.askSpot({ kind: 'primary', source: 'step' }, ticket), 'handoff', 'the step of a ticket in review is its hand-off');
  assert.strictEqual(u.askSpot({ kind: 'primary', source: 'step' }, { kind: 'ticket', stage: { cur: 'plan' }, step: { actor: 'you' } }), 'workspace');
  assert.strictEqual(u.askSpot({ kind: 'drafts' }, { kind: 'review' }), 'prs', 'a review space answers in its PRs');
  assert.strictEqual(u.askSpot({ kind: 'question' }, { kind: 'review' }), 'compose', 'but its agent still gets the composer');
  assert.strictEqual(u.askSpot({ kind: 'mystery', act: { id: 'merge', run() {} } }, ticket), 'act', 'an ask with its own act runs it');
});

test('an approved review space is Done and offers Clean up (D38)', () => {
  const rv = (review, over = {}) => ({ path: '/code/spaces/review-proj-9', key: 'PROJ-9', kind: 'review', state: 'idle', asks: [], review: { cur: 'approve', loaded: true, next: { actor: 'others', text: 'Waiting: watching 1 PR until it merges' }, ...review }, ...over });
  const done = stepOf(rv({ approved: true }), 'review-cleanup', 'answer-ask');
  assert.deepStrictEqual([...brief(done), done.count, done.next], ['Done', 'none', 'done', 'review-cleanup', 0, 'Approved: clean up when ready'], 'a button, never an ask');
  assert.strictEqual(u.stateOfStep(done, rv({ approved: true })), 'done');
  assert.deepStrictEqual(brief(stepOf(rv({ approved: true }))), ['Done', 'none', 'done', ''], 'Done with no clean up to offer');
  assert.deepStrictEqual(brief(stepOf(rv({ approved: false }), 'review-cleanup')), ['Watching', 'others', 'idle', ''], 'approved in part keeps watching the rest');
  assert.deepStrictEqual(brief(stepOf(rv({ approved: false }), 'approve-gh', 'review-cleanup')), ['Review', 'you', 'you', 'approve-gh'], 'and is yours while a PR is ready to approve');
  const again = stepOf(rv({ cur: 'rereview', approved: false, next: { actor: 'you', text: 'You: re-review api#7' } }), 'review-cleanup', 'answer-ask');
  assert.deepStrictEqual([...brief(again), again.next], ['Review', 'you', 'you', 'answer-ask', 'Re-review api#7'], 'a push or a re-request after the approval reopens it');
  for (const kind of ['turn', 'waiting']) {
    const s = stepOf(rv({ approved: true }, { asks: [ask(kind, { title: 'Answer review-proj-9-1' })] }), 'review-cleanup', 'answer-ask');
    assert.deepStrictEqual([...brief(s), s.count, u.yielded(s).length], ['Done', 'none', 'done', 'review-cleanup', 0, 1], `the reviewer's ${kind} does not reopen it`);
  }
  assert.strictEqual(stepOf(rv({ approved: true }, { asks: [ask('question', { title: 'Which base?' })] }), 'review-cleanup', 'answer-ask').word, 'Answer', 'a real question still asks');
  assert.strictEqual(stepOf(rv({ approved: true, working: true })).word, 'Working', 'a reviewer at work shows first');
  assert.strictEqual(stepOf(rv({ approved: true, paused: true }), 'resume-watch', 'review-cleanup').word, 'Paused', 'a paused watch cannot tell: resume first');
});

test('drafts to publish always outrank an approval; drafts left out are a quiet offer', () => {
  const rv = (review, over = {}) => ({ path: '/code/spaces/review-proj-9', key: 'PROJ-9', kind: 'review', state: 'idle', asks: [], review: { cur: 'approve', loaded: true, next: { actor: 'others', text: 'Waiting: watching 1 PR until it merges' }, ...review }, ...over });
  for (const id of ['publish', 'publish-gh', 'move-drafts']) {
    const s = stepOf(rv({ approved: true }), cand(id, { next: 'You: review 2 drafts, then submit' }), 'review-cleanup', 'publish-kept');
    assert.deepStrictEqual([...brief(s), s.count], ['Review', 'you', 'you', id, 1], `approved + drafts is not Done (${id})`);
  }
  const again = stepOf(rv({ cur: 'rereview', approved: false, next: { actor: 'you', text: 'You: review 1 draft, then submit' } }), cand('publish', { next: 'You: review 1 draft, then submit' }), 'review-cleanup');
  assert.deepStrictEqual([...brief(again), again.next], ['Review', 'you', 'you', 'publish', 'Review 1 draft, then submit'], 'approved earlier + a new draft is Publish');
  const waiting = stepOf(rv({ cur: 'publish', next: { actor: 'others', text: 'Waiting: author answers your review' } }), 'publish-kept');
  assert.deepStrictEqual([...brief(waiting), waiting.count], ['Watching', 'others', 'idle', 'publish-kept', 0], 'left-out drafts are offered, never an ask');
  assert.strictEqual(stepOf(rv({ approved: false }), 'publish-kept').primary, 'publish-kept', 'also while approved in part');
  assert.deepStrictEqual(brief(stepOf(rv({ approved: true }), 'review-cleanup', 'publish-kept')), ['Done', 'none', 'done', 'review-cleanup'], 'drafts left out do not hold Done back');
  assert.strictEqual(u.knows('publish-kept'), true);
});

test('the moment Send round is clicked the step is the agent\'s, over the hand-off and drafts it answers; a real question still comes first', () => {
  const review = { review: { round: 2, drafts: 8, submitted: 'x' } };
  const handoff = item('awaiting-review', 'review', { asks: [ask('handoff'), ask('drafts')], ticket: review });
  const cands = [cand('send-round'), cand('approve'), cand('answer-ask')];
  const clicked = u.stepOf(handoff, { candidates: cands, sending: { round: 2, optimistic: true } });
  assert.deepStrictEqual([...brief(clicked), clicked.next], ['Working', 'agent', 'work', '', 'Sending round 2'], 'no stale "8 drafts · Review hand-off" while the request is out');
  const delivered = u.stepOf(handoff, { candidates: cands, sending: { round: 2 } });
  assert.deepStrictEqual([delivered.word, delivered.next], ['Working', 'Picking up round 2'], 'then the server answered: the agent picks it up');
  const asked = u.stepOf({ ...handoff, asks: [ask('question'), ask('handoff')] }, { candidates: cands, sending: { round: 2, optimistic: true } });
  assert.deepStrictEqual([asked.word, asked.actor], ['Answer', 'you'], 'a question of the agent is never hidden by a round going out');
});

test('a ticket no session was ever started for has no agent yet: Start, never a red stop', () => {
  const fresh = item('research', 'research', { ticket: { sessions: [] } });
  const step = stepOf(fresh, 'start', 'resume');
  assert.deepStrictEqual([...brief(step), step.next], ['No agent yet', 'none', 'idle', 'start', 'Start picks repos, efforts and QA env']);
  assert.strictEqual(u.neverRan(fresh), true);
  const ended = item('research', 'research', { crew: { gone: true }, ticket: { sessions: [{ name: 'PROJ-12-1', state: 'exited' }] } });
  assert.deepStrictEqual(brief(stepOf(ended, 'start', 'resume')), ['Stopped', 'none', 'fail', 'resume'], 'one whose session ended is a stop');
  assert.strictEqual(u.neverRan(item('research', 'research')), false, 'sessions not listed: nothing is claimed');
  assert.deepStrictEqual(brief(stepOf(item('research', 'research', { crew: { pending: 'exited' }, ticket: { sessions: [] } }), 'start', 'resume')), ['Stopped', 'none', 'fail', 'resume'], 'a start that exited is a stop');
});

test('Z4-04: a plain shell is no agent session: a ticket with only a shell has no agent yet, never a stop', () => {
  const shell = { name: 'PROJ-14-sh-1', agent: 'shell' };
  const shellOnly = item('research', 'research', { ticket: { sessions: [shell] } });
  assert.deepStrictEqual(brief(stepOf(shellOnly, 'start', 'resume')), ['No agent yet', 'none', 'idle', 'start']);
  const fresh = item('research', 'research', { ticket: { sessions: [] } });
  assert.deepStrictEqual([u.neverRan(shellOnly), u.sessionGone(shellOnly)], [u.neverRan(fresh), u.sessionGone(fresh)], 'read as a ticket with no sessions');
  assert.strictEqual(u.neverRan(shellOnly), true);
  const withAgent = item('research', 'research', { crew: { gone: true }, ticket: { sessions: [shell, { name: 'PROJ-14-1', state: 'exited' }] } });
  assert.deepStrictEqual(brief(stepOf(withAgent, 'start', 'resume')), ['Stopped', 'none', 'fail', 'resume'], 'an agent session beside the shell that ended is a stop');
  assert.strictEqual(u.neverRan(withAgent), false);
});

test('Z7-03: a ticket at Review whose session is gone reads stopped, never "No agent yet"; drafts waiting make the send its one action', () => {
  const sessionGone = [
    // [what, item over, candidates, want brief, sessionGone]
    ['rounds sent, no session listed, drafts: Stopped, and Send starts it', { ticket: { sessions: [], review: { round: 4, sent: 3, submitted: 'x', drafts: 1 } } }, [cand('start'), cand('resume'), cand('send-round', { label: 'Start a session and send round 4 · 1' })],
      ['Stopped', 'none', 'fail', 'send-round'], true],
    ['rounds sent, no session listed, no drafts: Stopped, Resume', { ticket: { sessions: [], review: { round: 4, sent: 3, submitted: 'x' } } }, [cand('start'), cand('resume')], ['Stopped', 'none', 'fail', 'resume'], true],
    ['its terminal ended, drafts: Stopped, and Send starts it', { crew: { gone: true }, ticket: { sessions: [{ name: 'PROJ-12-1', state: 'exited' }] } }, [cand('resume'), cand('send-round')], ['Stopped', 'none', 'fail', 'send-round'], true],
    ['a session running: not gone', { crew: { session: 'PROJ-12-1' }, ticket: { sessions: [{ name: 'PROJ-12-1' }], review: { round: 2, sent: 1, submitted: 'x' } } }, [], null, false],
  ];
  for (const [what, over, cands, want, gone] of sessionGone) {
    const it = item('awaiting-review', 'review', over);
    if (want) assert.deepStrictEqual(brief(u.stepOf(it, { candidates: cands })), want, what);
    assert.strictEqual(u.sessionGone(it), gone, what);
  }
});

test('stageWord: the one word for where a ticket is, the header\'s', () => {
  const steps = (cur, done = false) => ['Research', 'Plan', 'Implement', 'QA', 'Review', 'Ship'].map((label, i, all) => ({ id: label.toLowerCase(), label, done: done || i < all.indexOf(cur), cur: !done && label === cur }));
  const cases = [
    [{ stage: { steps: steps('Plan') } }, 'Plan'],
    [{ stage: { steps: steps('QA') } }, 'QA'],
    [{ stage: { steps: steps('Ship') } }, 'Ship'],
    [{ stage: { steps: steps('', true) } }, 'Shipped'],
    [{ kind: 'review', stage: { steps: [{ id: 'approve', label: 'Approve', done: true }] } }, 'Done'],
    [{ kind: 'review', stage: { steps: [{ id: 'first', label: 'First pass', cur: true }] } }, 'First pass'],
    [{ stage: { steps: [] } }, ''],
    [{}, ''],
    [null, ''],
  ];
  for (const [item, want] of cases) assert.strictEqual(u.stageWord(item), want, JSON.stringify(item));
});

test('askAsked: the question a session asks, whole, from its last message; never a cut excerpt (N-T11)', () => {
  const lead = 'Your update session reports that the plugins have new versions. Before I next use any of them I need to know where the change belongs.';
  const q = 'Should I make the skill and code changes in the worktree\'s checkout?';
  const got = u.askAsked({ kind: 'turn', detail: lead.slice(0, 99) + '…', message: `**Status**\n\n${lead}\n\n- one\n- two\n\n${q}` });
  assert.deepStrictEqual([lead.length > 100, got.text, got.whole.startsWith('Status Your update session'), got.whole.endsWith(q), /…|\.\.\./.test(got.text)], [true, q, true, true, false]);
  assert.strictEqual(u.askAsked({ kind: 'turn', message: 'I ran the tests.\n\n1. api\n2. web\n\nShould I open the PR now,\nor wait for the round?' }).text, 'Should I open the PR now, or wait for the round?', 'a question that wraps stays whole; the list above it is not its opening');
  const told = u.askAsked({ kind: 'turn', message: `${lead} I am done.` });
  assert.deepStrictEqual([told.text, told.whole], [`${lead} I am done.`, ''], 'a message that asks nothing shows whole, on one line');
  assert.deepStrictEqual(u.askAsked({ kind: 'turn', detail: 'first line\nsecond' }), { text: 'first line', whole: '' }, 'with no message, the words it had');
});

test('lastQuestion: the last sentence that asks, on one line, without its "and"', () => {
  assert.strictEqual(u.lastQuestion('I ran the tests. They pass.\nShould I open the PR now,\nor wait? Thanks.'), 'Should I open the PR now, or wait?');
  assert.strictEqual(u.lastQuestion('Which one? Both work; and which do you want first?'), 'Which do you want first?');
  assert.strictEqual(u.lastQuestion('Done. Nothing more to do.'), '');
  assert.strictEqual(u.lastQuestion(null), '');
});

test('placeOf: one place a workspace, Home\'s states with Parked and Quiet apart; isParked and isQuiet read it', () => {
  const home = require('../web/homeutil.js');
  const NOW = Date.parse('2026-03-30T12:00:00Z'), since = new Date(NOW - 9 * 86400000).toISOString();
  const cases = [
    ['parked by hand', { card: { lane: 'parked' }, parked: true }, 'parked'],
    ['quiet 9 days', { parked: true, since, card: { lane: 'implementing' }, step: { tone: 'idle' } }, 'quiet'],
    ['9 days, blocked on others', { parked: true, since, card: { lane: 'in-review' }, step: { tone: 'wait', actor: 'others' } }, 'waiting'],
    ['9 days, the step yours', { parked: true, since, card: { lane: 'implementing' }, step: { actor: 'you', tone: 'you' } }, 'you'],
    ['finished and merged', { card: { lane: 'merged' }, step: { tone: 'done' } }, 'done'],
    ['finished, in the parked lane', { card: { lane: 'parked' }, step: { tone: 'done' } }, 'parked'],
    ['hidden', { hidden: true, card: { lane: 'implementing' }, step: { tone: 'idle' } }, 'parked'],
    ['idle', { card: { lane: 'implementing' }, step: { tone: 'idle' } }, 'idle'],
    ['parked lane, its agent at work', { parked: true, card: { lane: 'parked' }, agentWorking: true }, 'working'],
    ['parked lane, an ask open', { parked: true, card: { lane: 'parked' }, asks: [{ state: 'open' }] }, 'you'],
    ['a review request, no card', { kind: 'review-request', step: { tone: 'wait', actor: 'others' } }, 'waiting'],
  ];
  const HOME = { you: 'you', stopped: 'stopped', working: 'agent', waiting: 'others', idle: 'idle', done: 'done', parked: 'parked', quiet: 'parked' };
  for (const [name, item, want] of cases) {
    assert.deepStrictEqual([u.placeOf(item, NOW), u.isParked(item, NOW), u.isQuiet(item, NOW)], [want, want === 'parked', want === 'quiet'], name);
    assert.strictEqual(home.stateOf(item), HOME[want], `${name}: Home's state`);
  }
});

test('questionOf: the question of a message, a block at a time', () => {
  const pass = 'Done with the pass. Open items:\n- rename the flag\n- drop the old route\n- add the test\n\nShould I do all three now?';
  const flush = 'Open items:\n- rename the flag\n- drop the old route\nShould I do all three now?';
  const wrapped = 'I can go two ways here. Should I keep the cursor by id\nor switch to created_at, which is stable?';
  const cases = [
    [pass, 'Should I do all three now?'],
    [flush, 'Should I do all three now?'],
    [wrapped, 'Should I keep the cursor by id or switch to created_at, which is stable?'],
    ['Two things left:\n1. Which cursor should the list page by?\n2. Keep the old route', 'Which cursor should the list page by?'],
    ['- Should the flag default\n  to on?\n- keep the route', 'Should the flag default to on?'],
    ['All done.', ''],
  ];
  for (const [text, want] of cases) assert.strictEqual(u.questionOf(text), want, text);
  assert.deepStrictEqual(u.blocksOf(flush), ['Open items:', 'rename the flag', 'drop the old route', 'Should I do all three now?'], 'a flush line after a list item starts a block');
  assert.strictEqual(u.askAsked({ message: flush }).text, 'Should I do all three now?', 'the header reads the same rule');
});

test('askOrder: a real ask leads, a turn that merely ended comes last', () => {
  const NOW = Date.parse('2026-12-10T12:00:00Z'), ago = h => new Date(NOW - h * 3600000).toISOString();
  const asks = [
    { id: 't', kind: 'turn', since: ago(4), message: 'All done here.' },
    { id: 'q', kind: 'decision', source: 'asks', since: ago(1) },
    { id: 'm', kind: 'merge', since: ago(37) },
    { id: 'tq', kind: 'turn', since: ago(2), message: 'Shall I open the PR?' },
  ];
  assert.deepStrictEqual([...asks].sort(u.askOrder).map(a => a.id), ['tq', 'q', 'm', 't']);
  assert.deepStrictEqual(asks.map(a => [a.id, u.askRests(a), u.askTier(a)]), [['t', true, 0], ['q', false, 0], ['m', false, 2], ['tq', false, 0]]);
  const held = [{ id: 'old', kind: 'question', since: ago(5) }, { id: 'lock', kind: 'devenv', holdsOthers: 2, since: ago(1) }, { id: 'undated', kind: 'question' }];
  assert.deepStrictEqual([...held].sort(u.askOrder).map(a => a.id), ['lock', 'old', 'undated'], 'one that holds others first, an undated one after the dated');
  assert.deepStrictEqual([u.askTier({ kind: 'review' }), u.askTier({ kind: 'cleanup' }), u.askTier(null), u.askRests({ kind: 'turn', source: 'asks' })], [1, 2, 0, false]);
});

test('bucketWord: one table of state words, read by every surface', () => {
  assert.deepStrictEqual([u.bucketWord('waiting'), u.bucketWord('you', true), u.bucketWord('you'), u.bucketWord('working'), u.bucketWord('quiet'), u.bucketWord('nope')], ['Blocked', 'You', 'Needs you', 'Working', 'Quiet', '']);
  assert.deepStrictEqual(u.STATE_TABLE.map(r => r[0]), ['you', 'stopped', 'working', 'waiting', 'idle', 'done', 'parked', 'quiet']);
  assert.deepStrictEqual(u.BUCKETS.map(([id, name]) => name), ['Needs you', 'Stopped', 'Working', 'Blocked', 'Idle', 'Parked & quiet'], 'the buckets are named from the table');
  const fs = require('node:fs'), path = require('node:path'), web = path.join(__dirname, '..', 'web');
  const files = fs.readdirSync(web, { recursive: true }).filter(f => /\.(js|css|html)$/.test(f) && path.basename(f) !== 'steputil.js');
  const said = files.filter(f => /Agents working|Waiting on others/.test(fs.readFileSync(path.join(web, f), 'utf8')));
  assert.deepStrictEqual(said, [], 'no surface words a state outside the table');
});

test('derivedTitle: a session of no ticket is named whole, a ticket\'s keeps its verb (N-U8)', () => {
  assert.strictEqual(u.derivedTitle({ key: '', verb: 'Reply to Plugins and sandbox s…', text: 'Reply to Plugins and sandbox sessions keep failing' }), 'Reply to Plugins and sandbox sessions keep failing');
  assert.strictEqual(u.derivedTitle({ key: 'PROJ-1', verb: 'Reply to session 2', text: 'Reply to PROJ-1-2' }), 'Reply to session 2');
  assert.deepStrictEqual([u.derivedTitle({ key: '', verb: 'Take the dev env' }), u.derivedTitle({ detail: 'd' }), u.derivedTitle(null)], ['Take the dev env', 'd', '']);
});

test('restOf: Parked is the one you parked; a card quiet for over a week in any other lane is Quiet with its days', () => {
  const NOW = Date.parse('2026-03-30T12:00:00Z'), ago = d => new Date(NOW - d * 86400000).toISOString();
  const parked = { key: 'P-1', parked: true, since: ago(30), card: { lane: 'parked' } };
  const quiet = { key: 'P-2', parked: true, since: ago(9.4), card: { lane: 'staging' } };
  assert.deepStrictEqual([u.restOf(parked, NOW).kind, u.restOf(parked, NOW).text], ['parked', 'Parked']);
  assert.deepStrictEqual([u.restOf(quiet, NOW).kind, u.restOf(quiet, NOW).text, u.restOf(quiet, NOW).days], ['quiet', 'Quiet · 9d', 9]);
  assert.strictEqual(u.restOf({ key: 'P-3', parked: true }, NOW).kind, 'parked', 'no card: taken at its word');
  assert.strictEqual(u.restOf({ key: 'P-4', card: { lane: 'staging' } }, NOW), null, 'neither');
  assert.strictEqual(u.restOf({ ...quiet, since: '' }, NOW).text, 'Quiet', 'no age known: the word alone');
  // the step says the same word, so the header and the rail read it from one place
  assert.deepStrictEqual([u.stepOf(parked, { now: NOW }).word, u.stepOf(quiet, { now: NOW }).word], ['Parked', 'Quiet']);
  assert.match(u.stepOf(quiet, { now: NOW }).next, /^Quiet · 9d: nothing of it moved for over a week/);
  // restName names a section by what it holds; isQuiet tells the one resting on its own
  assert.deepStrictEqual([u.restName([parked], NOW), u.restName([quiet], NOW), u.restName([parked, quiet], NOW), u.restName([{ key: 'H', hidden: true }], NOW)], ['Parked', 'Quiet', u.REST_WORDS, 'Parked']);
  assert.deepStrictEqual([u.isQuiet(quiet, NOW), u.isQuiet(parked, NOW), u.isQuiet({ key: 'P-5' }, NOW)], [true, false, false]);
  assert.deepStrictEqual([u.bucketOf({ ...parked, step: u.stepOf(parked) }), u.bucketOf({ ...quiet, step: u.stepOf(quiet, { now: NOW }) })], ['parked', 'parked'], 'one bucket holds both');
  assert.strictEqual(u.BUCKETS.find(([id]) => id === 'parked')[1], 'Parked & quiet');
});

test('a turn that ended with a background agent or teammates left running answers the round: Approve is on; mid-turn it waits (bgagent-turn)', () => {
  const r = require('../web/reviewutil.js').reviewutil, sent = { n: 2, verdict: 'changes', delivered: 'typed' };
  // the session as the server reports it (tickets.claudeState): idle with its background work named, or at work
  const at = session => {
    const it = { ...item('awaiting-review', 'review', { ticket: { review: { round: 3, submitted: 'x' } } }), sessions: [{ agent: 'claude', ...session }], asks: [{ id: 'R-01', state: 'open' }] };
    return { ...it, agentWorking: u.agentWorkingOf(it) };
  };
  for (const [name, session, want] of [
    ['its turn ended, a background agent alive', { state: 'idle', detail: 'background: 1 agent' }, [false, true, 'round 2 answered', '']],
    ['its turn ended, two teammates at work', { state: 'idle', detail: 'background: 2 teammates' }, [false, true, 'round 2 answered', '']],
    ['its turn ended, a background shell', { state: 'idle', detail: 'background shell' }, [false, true, 'round 2 answered', '']],
    ['mid-turn', { state: 'working', detail: 'responding' }, [true, false, 'round 2 · waits on you', 'Round 2 waits on you · answer the open ask, then approve once the agent answers']],
  ]) {
    const it = at(session);
    const why = r.reviewFoot({ ticket: true, status: 'awaiting-review', prs: 0, next: 3, rounds: [sent], now: u.roundNow(it), queued: [] }).why;
    assert.deepStrictEqual([it.agentWorking, u.allowed('approve', it), u.reviewNote(it), why], want, name);
  }
});

test('a turn that ended with background work left answers the round as the board shows it, its card and step at work: Approve is on (bg-hold-approve)', () => {
  const S = require('../web/sessutil.js'), sent = { n: 2, verdict: 'changes', delivered: 'typed' };
  // the item as the inventory builds it: the card's status from the board (a background turn shows as
  // working, dashutil.displayState), agentWorking, then the step lifted by its sessions (inventory.applyStep)
  const at = (session, extra = {}) => {
    const base = { ...item('awaiting-review', 'review', { ticket: { review: { round: 3, submitted: 'x' } } }), sessions: [{ agent: 'claude', id: 's1', name: 'PROJ-12-claude', ...session }], card: { status: 'working' }, ...extra };
    const it = { ...base, agentWorking: u.agentWorkingOf(base) };
    const st = u.stepOf(it, { candidates: [] }), lifted = S.lift(st, S.summary({ ...it, step: st }));
    if (lifted !== st && lifted.tone === 'work' && !lifted.background) it.agentWorking = true;
    return { ...it, step: lifted, state: u.stateOfStep(lifted, it) };
  };
  for (const [name, session, want] of [
    ['two teammates at work', { state: 'idle', detail: 'background: 2 teammates' }, [true, 'round 2 answered']],
    ['a background shell', { state: 'idle', detail: 'background shell' }, [true, 'round 2 answered']],
    ['mid-turn', { state: 'working', detail: 'responding' }, [false, 'round 2 · agent working']],
    // the header's Approve waits for the helpers the server lists, as the foot's does (W115)
    ['two teammates the server lists', { state: 'idle', detail: 'background: 2 teammates', helpers: [{ name: 'a', kind: 'teammate' }, { name: 'b', kind: 'teammate' }] }, [false, 'round 2 answered']],
  ]) {
    const it = at(session);
    assert.deepStrictEqual([u.allowed('approve', it), u.reviewNote(it)], want, name);
  }
});

// W115: what blocks review is the ticket's own session while it works, named and timed from its
// newest prompt, then its helpers; a shell is none, and nothing at work lists nothing.
test('blockersOf lists the session at work and its helpers; agentIdleOf finds an idle agent to ask (W115)', () => {
  const team = [{ name: 'fable-handoff', kind: 'teammate' }];
  const it = sessions => ({ ...item('research', 'research'), sessions });
  const me = { name: 'Agent (this session)', kind: 'session', started: '2026-01-01T10:00:00Z' };
  assert.deepStrictEqual(u.blockersOf(it([{ agent: 'claude', state: 'working', transcript: { promptAt: '2026-01-01T10:00:00Z' } }])), [me]);
  assert.deepStrictEqual(u.blockersOf(it([{ agent: 'claude', state: 'idle', detail: 'background: 1 teammate', helpers: team }])), team);
  assert.deepStrictEqual(u.blockersOf(it([{ agent: 'claude', state: 'idle' }, { agent: 'shell', state: 'working' }])), []);
  assert.deepStrictEqual(u.blockersOf(it([{ agent: 'claude', state: 'starting' }])), [{ ...me, started: '' }]);
  assert.deepStrictEqual([u.agentIdleOf(it([{ agent: 'claude', state: 'idle' }])), u.agentIdleOf(it([{ agent: 'claude', state: 'working' }])), u.agentIdleOf(it([{ agent: 'shell', state: 'idle' }])), u.agentIdleOf(it([]))], [true, false, false, false]);
});

test('helpersOf lists what the sessions\' ended turns left running; the chip of a round held for them says how many (bg-hold-approve)', () => {
  const team = [{ name: 'fable-handoff', kind: 'teammate' }, { name: 'fable-ops-skills', kind: 'teammate' }];
  const it = (over = {}) => ({ ...item('awaiting-review', 'review', { ticket: { review: { round: 3, submitted: 'x', queued: [2], verdict: 'approved' } } }), sessions: [{ agent: 'claude', state: 'idle', detail: 'background: 2 teammates', helpers: team }], ...over });
  assert.deepStrictEqual(u.helpersOf(it()), team);
  assert.deepStrictEqual(u.helpersOf(it({ sessions: [{ agent: 'claude', state: 'idle', detail: 'background shell' }] })), []);
  assert.strictEqual(u.reviewNote(it()), 'approved · goes once 2 helpers finish');
  assert.strictEqual(u.reviewNote(it({ ticket: ticket('awaiting-review', { review: { round: 3, submitted: 'x', queued: [2] } }), sessions: [{ agent: 'claude', state: 'idle', detail: 'background: 1 teammate', helpers: team.slice(0, 1) }] })), 'round 2 queued · goes once 1 helper finishes');
  assert.strictEqual(u.reviewNote(it({ sessions: [] })), 'round 2 queued');
});

test('a stopped ticket whose Resume the server refuses: Start, with why in Next', () => {
  const stopped = cant => item('implementing', 'implement', { state: 'fail', crew: { pending: 'exited' }, ticket: { sessions: [{ agent: 'claude' }], resumeCant: cant } });
  const s = stepOf(stopped('no-directory'), 'start');
  assert.deepStrictEqual([...brief(s), s.next], ['Stopped', 'none', 'fail', 'start', "Can't resume, directory gone: start a new session"]);
  assert.strictEqual(stepOf(stopped('no-session'), 'start').next, "Can't resume, no conversation: start a new session");
  assert.deepStrictEqual(u.cantResume(stopped('no-directory')), { line: 'directory gone', why: '' });
  assert.strictEqual(u.cantResume(stopped('')), null);
  assert.strictEqual(stepOf(stopped(''), 'resume').next, 'Resume the agent');
});
