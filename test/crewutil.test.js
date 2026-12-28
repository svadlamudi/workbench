// Tests for web/crewutil.js, the workspace header's notes, Next, status line, primary and agent feed.
const test = require('node:test');
const assert = require('node:assert');
const u = require('../web/crewutil.js');

const item = (cur, over = {}) => ({ key: 'PROJ-12', kind: 'ticket', state: 'work', status: '', changed: 0, asks: [], stage: { cur }, ...over });
const activity = (over = {}) => ({ writing: '', subagents: { done: 0, total: 0 }, exitReason: '', lastLine: '', dead: false, ...over });

test('stageNotes: one note per stage from what is known', () => {
  const cases = new Map([
    [['research', {}, { activity: activity({ subagents: { done: 3, total: 4 } }) }], { research: '3 of 4 agents done' }],
    [['research', {}, { starting: true }], { research: 'starting' }],
    [['plan', {}, { planVersion: 1 }], { plan: 'v1 ready' }],
    [['implement', { changed: 71 }, {}], { implement: '71 files so far' }],
    [['implement', { changed: 1 }, {}], { implement: '1 file so far' }],
    [['qa', {}, { qaRun: 4 }], { qa: 'QA run 4' }],
    [['review', {}, { round: 10 }], {}],
    [['ship', {}, { prs: 5 }], { ship: 'PRs open' }],
    [['ship', {}, { prs: 5, merging: true }], { ship: 'merging' }],
    [['ship', {}, {}], {}],
  ]);
  for (const [[cur, over, data], want] of cases) assert.deepStrictEqual(u.stageNotes(item(cur, over), data), want, `${cur} ${JSON.stringify(data)}`);
});

test('nextFor: actor-aware Next', () => {
  const cases = [
    [item('research'), { pending: 'none' }, { actor: 'you', text: 'You: confirm start' }],
    [item('implement', { state: 'fail' }), { activity: activity({ dead: true, exitReason: 'sign-in expired' }) }, { actor: 'stopped', text: 'Stopped: sign in again, then resume' }],
    [item('implement'), { activity: activity({ dead: true, exitReason: 'killed' }) }, { actor: 'stopped', text: 'Stopped: resume the agent' }],
    [item('plan', { state: 'you', asks: [{ title: 'Decide R-04' }] }), {}, { actor: 'you', text: 'You: Decide R-04' }],
    [item('research'), { activity: activity({ subagents: { done: 3, total: 4 } }) }, { actor: 'agent', text: 'Agent: research, 3 of 4' }],
    [item('implement'), {}, { actor: 'agent', text: 'Agent: implement + test' }],
    [item('review', { state: 'you' }), {}, { actor: 'you', text: 'You: review hand-off' }],
    [item('qa', { state: 'wait', status: 'the dev env' }), {}, { actor: 'others', text: 'Waiting: the dev env' }],
    [item('ship', { state: 'done' }), {}, { actor: 'none', text: 'Done' }],
  ];
  for (const [it, data, want] of cases) assert.deepStrictEqual(u.nextFor(it, data), want, want.text);
});

test('statusLine: red exit with what was kept, pausing, the live line', () => {
  assert.deepStrictEqual(u.statusLine(item('implement', { changed: 3, state: 'fail' }), { activity: activity({ dead: true, exitCode: 1, exitReason: 'sign-in expired' }) }),
    { state: 'fail', text: 'claude exited 1 (sign-in expired) · 3 changed files kept' });
  assert.deepStrictEqual(u.statusLine(item('implement'), { pausing: true, activity: activity({ lastLine: 'Edit a.go' }) }), { state: 'work', text: 'Pausing after this step' });
  assert.deepStrictEqual(u.statusLine(item('implement'), { activity: activity({ lastLine: 'Write api/export.go' }) }), { state: 'work', text: 'Write api/export.go' });
  assert.deepStrictEqual(u.statusLine(item('review', { state: 'you', status: 'Hand-off written' }), {}), { state: 'you', text: 'Hand-off written' });
  assert.deepStrictEqual(u.statusLine(item('research'), { pending: 'none' }), { state: 'idle', text: 'Not started · pick repos, efforts and QA env' });
  const ran = { ticket: { status: 'implementing' } }, gone = { state: 'fail', text: 'No agent session · the worktrees and the plan stay' };
  assert.deepStrictEqual(u.statusLine(item('implement', ran), { pending: 'none' }), gone, 'a ticket under way with no session stopped');
  assert.deepStrictEqual(u.statusLine(item('implement', ran), { loaded: true, session: null }), gone, 'so did one whose session is gone');
  assert.deepStrictEqual(u.statusLine(item('plan', { state: 'idle' }), { paused: true }), { state: 'idle', text: 'Paused by you' });
});

test('primaryFor: one primary per state', () => {
  const cases = [
    [item('research'), { pending: 'none' }, 'start'],
    [item('research'), { pending: 'exited' }, 'resume'],
    [item('implement'), { activity: activity({ dead: true, exitReason: 'sign-in expired' }) }, 'signin-resume'],
    [item('implement'), { activity: activity({ dead: true, exitReason: 'panic' }) }, 'resume'],
    [item('implement', { state: 'idle' }), { paused: true }, 'stop-pending'],
    [item('implement'), { paused: true }, ''],
    [item('implement'), {}, ''],
    [item('implement', { kind: 'review' }), { activity: activity({ dead: true }) }, ''],
    [item('implement', { key: '' }), { pending: 'none' }, ''],
  ];
  for (const [it, data, want] of cases) assert.strictEqual(u.primaryFor(it, data), want, JSON.stringify(data));
});

test('feedModel: the agent\'s words whole, its calls folded into runs, the exit last', () => {
  const messages = [
    { role: 'user', text: 'start\nwith care' },
    { role: 'assistant', at: 't1', text: 'Looking at the export.\nmore', tools: [{ name: 'Read', detail: 'api/export.go' }, { name: 'Bash', detail: 'go test ./...\nline 2' }] },
    { role: 'assistant', at: 't2', tools: [{ name: 'Edit', detail: '/home/me/ws/ACME-12/api/export.go' }] },
    { role: 'note', text: 'Compacted' },
  ];
  const m = u.feedModel(messages, {});
  assert.deepStrictEqual(m.blocks.map(b => [b.kind, b.kind === 'run' ? b.summary : b.text]), [
    ['you', 'start'], ['text', 'Looking at the export.\nmore'], ['run', '3 steps · Edited api/export.go'], ['note', 'Compacted'],
  ]);
  const run = m.blocks[2];
  assert.deepStrictEqual([run.id, run.n, run.label, run.last, run.open, run.live], ['t1#0', 3, '3 steps', 'Edited api/export.go', false, false], 'calls in a row are one run, across messages');
  assert.deepStrictEqual(run.steps[1], { words: 'Ran go test ./...', name: 'Bash', detail: 'go test ./...\nline 2' }, 'the raw call is kept for the opened run');
  assert.deepStrictEqual(m.questions, []);
  const live = u.feedModel(messages.slice(0, 2), { working: true }).blocks.pop();
  assert.deepStrictEqual([live.kind, live.live, live.open, live.summary], ['run', true, true, '2 steps · Ran go test ./...'], 'the newest run of a working agent is open');
  const one = u.feedModel([{ role: 'assistant', tools: [{ name: 'Bash', detail: 'make' }] }], {}).blocks[0];
  assert.deepStrictEqual([one.label, one.summary], ['1 step', '1 step · Ran make']);
  const cut = u.feedModel([{ role: 'assistant', toolsMore: 4, tools: [{ name: 'Bash', detail: 'make' }] }], {}).blocks[0];
  assert.deepStrictEqual([cut.n, cut.label, cut.steps[0].detail], [5, '5 steps', '4 earlier calls not kept']);
  const dead = u.feedModel(messages, { dead: true, exitCode: 1, exitReason: 'sign-in expired' }).blocks;
  assert.deepStrictEqual(dead[dead.length - 1], { kind: 'exit', text: 'The agent\'s session ended (exit 1): sign-in expired' });
  assert.strictEqual(u.feedModel(Array.from({ length: 100 }, () => messages[1]), {}, { max: 5 }).blocks.length, 5);
});

test('feedModel: what the agent asks of you is pinned whole, with the chip\'s verb, and not said twice', () => {
  const long = 'Should the cursor move to the jobs table, which takes one more migration and survives a restart, or ride in the job payload, which needs none and is lost when a job is retried from scratch?';
  const asking = [{ role: 'assistant', at: 't1', text: 'One thing is yours.', tools: [{ name: 'Read', detail: 'a.go' }, { name: 'AskUserQuestion', detail: long }] }];
  const pending = u.feedModel(asking, {});
  assert.deepStrictEqual(pending.questions.map(q => [q.verb, q.text, q.ask]), [['Reply', long, null]], 'a transcript ending on a question is one, whole');
  assert.deepStrictEqual(pending.blocks.map(b => b.kind), ['text', 'run'], 'the pinned question is not the last line too');
  const answered = u.feedModel([...asking, { role: 'user', text: 'the jobs table' }], {});
  assert.deepStrictEqual([answered.questions, answered.blocks.map(b => b.kind)], [[], ['text', 'run', 'asked', 'you']], 'answered, it is history');
  const turn = { id: 'a1', kind: 'turn', state: 'open', title: 'Answer ACME-12', detail: '' };
  const item = asks => ({ path: '/ws/ACME-12', asks });
  assert.deepStrictEqual(u.feedModel(asking, {}, { item: item([turn]) }).questions.map(q => [q.verb, q.text, q.ask]), [['Reply', long, turn]], 'an ask that names only its session takes the transcript\'s question');
  assert.strictEqual(u.feedModel([], {}, { item: item([turn]) }).questions[0].text, 'the agent asks in its terminal', 'never the session\'s name');
  assert.strictEqual(u.feedModel(asking, {}, { item: item([{ ...turn, detail: 'Which store?\n1. jobs\n2. payload' }]) }).questions[0].text, 'Which store?\n1. jobs\n2. payload', 'its own words, every line');
  const gate = { id: 'g', kind: 'decision', state: 'open', title: '2 decisions: store', questions: [{ text: 'Which store?', options: [{ label: 'Jobs table', recommended: true }, { label: 'Payload' }] }, { text: 'Page size?', options: ['100', '500'] }] };
  const q = u.feedModel([], {}, { item: item([gate, { id: 's', kind: 'handoff', source: 'derived', state: 'open', title: 'Review hand-off' }, { id: 'd', kind: 'drafts', state: 'open', title: '3 drafts' }]) }).questions;
  assert.deepStrictEqual(q.map(x => [x.verb, x.text, x.parts]), [['Decide', '', [{ text: 'Which store?', options: ['Jobs table', 'Payload'] }, { text: 'Page size?', options: ['100', '500'] }]]], 'a decision lists its questions and options; a hand-off or drafts to send are no question of the agent');
  assert.deepStrictEqual(u.feedModel(asking, { dead: true }, { item: item([turn]) }).questions, [], 'a dead session asks nothing');
});

test('startConsequence and the QA env choices', () => {
  assert.strictEqual(u.startConsequence({ key: 'PROJ-12', spaces: '~/code/spaces/', repos: ['api', 'web'], branch: 'alex/PROJ-12', qaEnv: 'sandbox' }),
    'Start creates ~/code/spaces/PROJ-12: 2 worktrees on branch alex/PROJ-12, a sandbox and the agent. Nothing is pushed.');
  assert.strictEqual(u.startConsequence({ key: 'PROJ-12', spaces: '~/code/spaces', repos: ['api', 'web'], exists: true }),
    'Start begins a new conversation in ~/code/spaces/PROJ-12: its 2 worktrees and the plan stay. Nothing is pushed.', 'a workspace that stands is kept: nothing is created');
  assert.strictEqual(u.startConsequence({ key: 'PROJ-12', spaces: '~/ws', stopAfter: 'research' }),
    'Start creates ~/ws/PROJ-12: the worktrees research picks and the agent, which stops after research. Nothing is pushed.');
  assert.deepStrictEqual(u.qaEnvChoices({ sandbox: true, devEnv: 'acme-dev' }), [{ id: 'sandbox', label: 'Its own sandbox' }, { id: 'dev', label: 'The shared acme-dev (queued)' }]);
  assert.deepStrictEqual(u.qaEnvChoices({}), []);
});

test('persona and sessionWord', () => {
  assert.strictEqual(u.persona({ kind: 'ticket' }), 'My ticket');
  assert.strictEqual(u.persona({ kind: 'review' }), 'PR review');
  assert.strictEqual(u.persona({ kind: 'ask' }), 'Investigation');
  assert.strictEqual(u.persona({ kind: 'task' }), 'Scratch');
  assert.strictEqual(u.sessionWord({ state: 'work' }, {}), 'working');
  assert.strictEqual(u.sessionWord({ state: 'work' }, { dead: true }), 'stopped');
  assert.strictEqual(u.sessionWord({ state: 'idle' }, {}), 'idle');
  assert.strictEqual(u.sessionWord({ state: 'you', step: { actor: 'you', tone: 'you' } }, {}), 'waiting on you');
  assert.strictEqual(u.sessionWord({ state: 'you', agentWorking: true, step: { actor: 'you', tone: 'you' } }, {}), 'working');
  assert.strictEqual(u.sessionWord({ state: 'idle', step: { word: 'Paused', tone: 'idle' } }, {}), 'paused');
  assert.strictEqual(u.sessionWord({ state: 'fail', step: { word: 'Stopped', tone: 'fail' } }, {}), 'stopped');
});

test('primaryFor: a ticket under way with no session resumes, one never started starts', () => {
  const under = item('implement', { state: 'idle', ticket: { status: 'implementing' } });
  assert.strictEqual(u.primaryFor(under, { loaded: true, session: null }), 'resume');
  assert.strictEqual(u.primaryFor(under, { loaded: false, session: null }), '', 'not before the sessions are read');
  assert.strictEqual(u.primaryFor(under, { pending: 'none' }), 'resume');
  assert.strictEqual(u.primaryFor(item('research', { state: 'idle', ticket: { status: 'todo' } }), { pending: 'none' }), 'start');
  assert.strictEqual(u.primaryFor(item('review', { state: 'idle', ticket: { status: 'awaiting-review' } }), { loaded: true, session: null }), '', 'a hand-off needs no agent');
});

test('continuePlan: Continue always clears the hold and messages only an idle agent', () => {
  assert.deepStrictEqual(u.continuePlan({ working: false, session: 'PROJ-12-1' }), { clearHold: true, message: u.CONTINUE });
  assert.deepStrictEqual(u.continuePlan({ working: true, session: 'PROJ-12-1' }), { clearHold: true, message: '' });
  assert.deepStrictEqual(u.continuePlan({ working: false, session: '' }), { clearHold: true, message: '' });
  assert.match(u.CONTINUE, /^Continue from the step you paused/);
});

test('askAction: the header button for a step no other primary acts on', () => {
  const withAsk = (kind, over = {}) => item('review', { state: 'you', asks: [{ id: 'a', kind, title: 'Which cursor?', state: 'open', ...over }] });
  const cases = new Map([
    [withAsk('waiting'), ['compose', 'Reply…']],
    [withAsk('question'), ['compose', 'Reply…']],
    [withAsk('question', { options: [{ label: 'Opaque' }] }), ['compose', 'Reply…']],
    [withAsk('question', { ref: 'R-06', options: [{ label: 'Opaque' }] }), ['needs', 'Reply…']],
    [withAsk('gate', { questions: [{ id: 'q1' }] }), ['plan', 'Decide…']],
    [withAsk('gate'), ['compose', 'Decide…']], // asked at the agent's own prompt: the plan holds nothing to pick (D41)
    [withAsk('decision', { session: 'PROJ-9-1' }), ['compose', 'Decide…']],
    [withAsk('handoff'), ['handoff', 'Review hand-off']],
    [withAsk('inbox', { act: { id: 'pr', label: 'Open PR' } }), ['act', 'Open PR']],
    [withAsk('blocked'), ['needs', 'Open on Home']],
    [withAsk('round-error'), ['rounds', 'Open rounds']],
    [item('review', { asks: [{ id: 's', kind: 'primary', source: 'step', state: 'open' }] }), ['handoff', 'Review hand-off']],
    [item('yours', { kind: 'review' }), ['prs', 'Open the PRs']],
  ]);
  const prompt = u.askAction({ key: 'PROJ-9', kind: 'review', asks: [{ kind: 'waiting', state: 'open' }] });
  assert.deepStrictEqual([prompt.id, prompt.label], ['compose', 'Reply…'], "a reviewer's prompt is never Open the PRs");
  for (const [it, [id, label]] of cases) { const a = u.askAction(it); assert.deepStrictEqual([a.id, a.label], [id, label]); assert.ok(a.consequence, label); }
  // a3-29: a decision with choices goes to the agent's prompt when the plan holds no open decision
  const choices = withAsk('decision', { options: [{ label: 'A' }, { label: 'B' }] });
  assert.deepStrictEqual([{ ...choices, planOpen: 0 }, { ...choices, planOpen: 2 }].map(it => { const a = u.askAction(it); return [a.id, a.label]; }), [['compose', 'Decide…'], ['plan', 'Decide…']]);
});

test('composerWords: where the message goes, the question it answers, and what sending does', () => {
  const it = item('implement');
  assert.deepStrictEqual(u.composerWords(it, 'PROJ-12-1', null), { to: "Message PROJ-12's agent · PROJ-12-1", question: '', placeholder: 'Tell the agent what to do next', consequence: 'goes to the agent as a message; nothing commits or pushes', send: 'Send' });
  assert.strictEqual(u.composerWords(it, 'PROJ-12-1', { title: 'Reply to the session', detail: 'Keep the cursor opaque?' }).question, 'Keep the cursor opaque?');
  assert.match(u.composerWords(it, '', null).consequence, /no agent session/);
  // with no session, a ticket's workspace sends by starting one; any other has nowhere to send it
  assert.deepStrictEqual([u.composerWords(it, '', null, { start: true }).send, u.composerWords(it, '', null, { start: true }).consequence],
    ['Start a session and send', 'no agent session runs here: this starts one on the message, its conversation resumed where it has one']);
  assert.deepStrictEqual([u.composerWords(it, '', null).send, u.composerWords(it, '', null).consequence], ['Send', 'no agent session runs here: start one from its card first']);
  assert.strictEqual(u.composerWords(it, 'PROJ-12-1', null, { start: true }).send, 'Send', 'a live session takes it as it is');
  assert.strictEqual(u.composerWords({}, '', null).to, 'Message the agent');
});

const menuState = (over = {}) => ({ session: 'PROJ-12', sessionLabel: 'PROJ-12', live: true, working: true, sessionWord: 'working', launch: 'known', model: 'opus', permissionMode: 'auto', selection: 0, conversations: [], codex: { found: true }, ...over });
const ids = items => items.filter(m => m !== 'sep').map(m => m.id);

test('agentMenu: short, every item with an id, a label and its consequence as the tooltip; what shows under a label is a few words, a row\'s own only why it is disabled', () => {
  const items = u.agentMenu(menuState());
  assert.deepStrictEqual(ids(items), ['agent.message', 'agent.selection', 'agent.attach', 'agent.terminal', 'agent.stop', 'agent.model', 'agent.permissions', 'agent.sidechat', 'agent.codex']);
  for (const m of u.flatMenu(items)) {
    assert.ok(m.id && m.label && m.tip, `${m.id} names its consequence`);
    assert.ok(!m.desc || m.desc.split(' ').length <= 12, `${m.id} says a few words: ${m.desc}`);
    assert.ok(!/\bclaude\b/.test([m.label, m.desc, m.tip, m.hint].join(' ')), `${m.id} does not say "claude"`);
  }
  assert.deepStrictEqual(items.filter(m => m !== 'sep' && m.desc && !m.disabled).map(m => m.id), [], 'no sentence under a row of the menu itself that can act');
  assert.strictEqual(new Set(u.flatMenu(items).map(m => m.id)).size, u.flatMenu(items).length, 'ids are unique');
});

test('agentMenu: a row that cannot act in the state is drawn disabled, why it cannot its second line and its tooltip (w127c)', () => {
  // [state, {id: why}] for each row disabled there; every other row acts
  const noSession = 'No agent session in this workspace', restart = 'No agent session to restart';
  const cases = [
    [{ selection: 3 }, {}],
    [{ selection: 0 }, { 'agent.selection': 'Select lines in the editor first' }],
    [{ working: false }, { 'agent.selection': 'Select lines in the editor first', 'agent.stop': 'Not running' }],
    [{ session: '', live: false, working: false, selection: 2 }, { 'agent.message': 'No agent runs here', 'agent.terminal': noSession, 'agent.stop': 'Not running', 'agent.model': restart, 'agent.permissions': restart }],
  ];
  for (const [over, want] of cases) {
    const items = u.agentMenu(menuState(over)), got = {};
    for (const m of items) if (m !== 'sep' && m.disabled) got[m.id] = m.desc;
    assert.deepStrictEqual(ids(items).filter(id => id !== 'agent.message'), ['agent.selection', 'agent.attach', 'agent.terminal', 'agent.stop', 'agent.model', 'agent.permissions', 'agent.sidechat', 'agent.codex'], `${JSON.stringify(over)}: every row drawn`);
    assert.deepStrictEqual(got, want, JSON.stringify(over));
  }
  const stop = u.agentMenu(menuState({ working: false })).find(m => m.id === 'agent.stop');
  assert.deepStrictEqual([stop.label, stop.desc, stop.tip, stop.key], ['Stop now', 'Not running', "The agent isn't working: nothing to stop", 'Escape Escape']);
  assert.strictEqual(u.agentMenu(menuState({ session: '', live: false, working: false })).find(m => m.id === 'agent.stop').tip, 'No agent session in this workspace');
  assert.strictEqual(u.agentMenu(menuState({ selection: 0 })).find(m => m.id === 'agent.selection').key, 'Mod+Alt+K', 'its key still shown');
  // a launch fixed with the session cannot take another model: left out, as it never applies there
  assert.deepStrictEqual(ids(u.agentMenu(menuState({ launch: 'fixed' }))).filter(id => /model|permissions/.test(id)), []);
  assert.strictEqual(u.agentMenu(menuState({ selection: 3 })).find(m => m.id === 'agent.selection').tip, "Pastes the 3 selected lines into the agent's prompt, with the file and line numbers");
  assert.strictEqual(u.agentMenu(menuState({ session: '', live: false }))[0].disabled, true);
  assert.strictEqual(u.agentMenu(menuState({ selection: 3 })).find(m => m.id === 'agent.selection').key, 'Mod+Alt+K', 'a key spec, written by the one formatter');
  const first = m => { const r = m[0]; return [r.label, r.act, r.dot || '']; };
  assert.deepStrictEqual([first(u.agentMenu(menuState({ waits: { kind: 'turn' }, working: false }))), first(u.agentMenu(menuState()))], [['Reply in terminal', 'reply', 'you'], ['Message agent…', 'message', '']]);
  assert.deepStrictEqual([u.messageLabel(true), u.messageLabel(false)], ['Reply…', 'Message agent…'], 'the one name the button, the first row and the composer share');
  assert.match(u.composerWords({ key: 'PROJ-12' }, 'PROJ-12-1', { kind: 'turn', title: 'Which one?' }).to, /^Reply to PROJ-12's agent/);
});

test('agentMenu: waiting at its prompt, one row shows the terminal and no Open its terminal follows', () => {
  const seps = items => items.map(m => (m === 'sep' ? 'sep' : m.id));
  for (const [over, want] of [
    [{ waits: { kind: 'turn' }, working: false }, ['agent.message', 'agent.selection', 'agent.attach', 'sep', 'agent.stop', 'sep', 'agent.model', 'agent.permissions', 'sep', 'agent.sidechat', 'agent.codex']],
    [{ waits: { kind: 'turn' }, working: true }, ['agent.message', 'agent.selection', 'agent.attach', 'sep', 'agent.stop', 'sep', 'agent.model', 'agent.permissions', 'sep', 'agent.sidechat', 'agent.codex']],
    [{ waits: { kind: 'turn' }, working: false, selection: 2 }, ['agent.message', 'agent.selection', 'agent.attach', 'sep', 'agent.stop', 'sep', 'agent.model', 'agent.permissions', 'sep', 'agent.sidechat', 'agent.codex']],
    [{ waits: { kind: 'turn' }, live: false, working: false }, ['agent.message', 'agent.selection', 'agent.attach', 'sep', 'agent.terminal', 'agent.stop', 'sep', 'agent.model', 'agent.permissions', 'sep', 'agent.sidechat', 'agent.codex']],
  ]) {
    const got = seps(u.agentMenu(menuState(over)));
    assert.deepStrictEqual(got, want, JSON.stringify(over));
    assert.ok(got[0] !== 'sep' && got[got.length - 1] !== 'sep' && !got.some((x, i) => x === 'sep' && got[i + 1] === 'sep'), 'no empty section');
  }
  const reply = u.agentMenu(menuState({ waits: { kind: 'turn' }, working: false }))[0];
  assert.deepStrictEqual([reply.label, reply.act, reply.dot, reply.dotLabel, reply.tip, reply.disabled], ['Reply in terminal', 'reply', 'you', 'waiting on you', "Shows PROJ-12's terminal with the keyboard at its prompt; answer it there", undefined]);
  assert.strictEqual(u.REPLY_TERMINAL, 'Reply in terminal');
});

test('a stopped agent: Resume first, a fresh start second', () => {
  assert.strictEqual(u.RESUME.label, 'Resume');
  assert.match(u.RESUME.consequence, /claude --resume/);
  assert.strictEqual(u.FRESH.label, 'Start session…');
  assert.deepStrictEqual(['{"error":"no-session","detail":"no conversation of PROJ-12 to resume"}', '{"error":"no-directory"}', '{"error":"submitting"}', 'tmux is not running'].map(u.resumeRefusal), [true, true, false, false],
    'only a ticket with no conversation kept goes on to a fresh start');
  const gone = { ...item('review', { state: 'you' }), ticket: { status: 'implementing' } };
  assert.strictEqual(u.primaryFor(gone, { loaded: true, session: null, pending: '', activity: {} }), 'resume', 'an agent whose terminal is gone mid-work offers Resume');
});

test('agentMenu: the session state is a dot on Open its terminal, in the state\'s tone, never loose text', () => {
  const term = over => u.agentMenu(menuState(over)).find(m => m.id === 'agent.terminal');
  assert.deepStrictEqual([['working', 'work'], ['waiting on you', 'you'], ['paused', 'idle'], ['stopped', 'fail'], ['idle', 'idle']].map(([w]) => [term({ sessionWord: w }).dot, term({ sessionWord: w }).dotLabel, term({ sessionWord: w }).hint]),
    [['work', 'working', undefined], ['you', 'waiting on you', undefined], ['idle', 'paused', undefined], ['fail', 'stopped', undefined], ['idle', 'idle', undefined]]);
});

test('agentMenu: Model and Permissions list the real choices, the current one marked', () => {
  const by = (items, id) => items.find(m => m !== 'sep' && m.id === id);
  const items = u.agentMenu(menuState());
  const model = by(items, 'agent.model'), perms = by(items, 'agent.permissions');
  assert.strictEqual(model.hint, 'Opus');
  assert.strictEqual(perms.hint, 'Auto');
  assert.deepStrictEqual(model.submenu.map(m => [m.label, !!m.check]), [['Applies on restart', false], ['Default', false], ['Fable', false], ['Opus', true], ['Sonnet', false], ['Haiku', false], ['Opusplan', false]]);
  assert.deepStrictEqual(perms.submenu.filter(m => m.check).map(m => m.value), ['auto']);
  assert.strictEqual(model.submenu[0].disabled, true);
  assert.strictEqual(by(model.submenu, 'agent.model.sonnet').tip, 'Restart PROJ-12 with the Sonnet model');
  assert.match(by(perms.submenu, 'agent.permissions.plan').tip, /^Restart PROJ-12 with Plan only: reads and plans/);
  assert.deepStrictEqual([by(perms.submenu, 'agent.permissions.plan').desc, by(model.submenu, 'agent.model.sonnet').desc], ['reads and plans; changes nothing', undefined], 'a permission says what it lets the agent do');

  const custom = by(u.agentMenu(menuState({ model: 'opus[1m]', permissionMode: '' })), 'agent.model');
  assert.deepStrictEqual(custom.submenu.filter(m => m.check).map(m => m.label), ['opus[1m]']);
  assert.strictEqual(by(u.agentMenu(menuState({ permissionMode: 'default' })), 'agent.permissions').submenu.find(m => m.check).label, 'Default');
  const noFlag = by(u.agentMenu(menuState({ permissionMode: '' })), 'agent.permissions');
  assert.deepStrictEqual([noFlag.hint, noFlag.submenu.find(m => m.check).label, by(noFlag.submenu, 'agent.permissions.default').value], ['Default', 'Default', 'default'],
    'a session launched with no mode ran Default; picking Default restarts it with default by name, never "" (which takes Settings\' mode)');
  const unknown = by(u.agentMenu(menuState({ launch: 'unknown', model: '' })), 'agent.model');
  assert.deepStrictEqual([unknown.hint, unknown.submenu.some(m => m.check)], ['', false]);
});

test('agentMenu: side chats fold into one submenu, Codex follows whether it is installed', () => {
  const side = u.agentMenu(menuState({ conversations: [{ id: 'c1', title: 'Why retry?' }, { id: 'c2' }] })).find(m => m.id === 'agent.sidechat');
  assert.strictEqual(side.hint, '2');
  assert.deepStrictEqual(side.submenu.filter(m => m !== 'sep').map(m => [m.label, m.act]), [['Ask a question', 'ask'], ['New conversation', 'newchat'], ['Why retry?', 'conversation'], ['Chat', 'conversation']]);
  assert.strictEqual(u.agentMenu(menuState()).find(m => m.id === 'agent.sidechat').submenu.length, 2);
  const codex = found => u.agentMenu(menuState({ codex: { found } })).find(m => m.id === 'agent.codex');
  assert.deepStrictEqual([codex(true).label, codex(true).act], ['Review this diff with Codex', 'codex']);
  assert.deepStrictEqual([codex(false).label, codex(false).act], ['Set up Codex…', 'codex-setup']);
  assert.match(codex(false).tip, /Settings › Agents/);
});

test('titleOnly: a no-ticket workspace is named by its title alone', () => {
  const cases = [
    [['nt-tidy-invoice-fixtures', 'Tidy invoice fixtures'], true],
    [['nt-tidy-up-the-fixtures-2', 'Tidy up the fixtures'], true],
    [['nt-tidy-invoice-fixtures', ''], false],
    [['nt-tidy-invoice-fixtures', '  '], false],
    [['PROJ-15', 'Paginate the payments list'], false],
    [['', 'A folder'], false],
    [[null, null], false],
  ];
  for (const [[key, title], want] of cases) assert.strictEqual(u.titleOnly(key, title), want, `${key} / ${title}`);
});

test('chipMotion: only what changed moves', () => {
  const at = (n, over = {}) => ({ path: '/w/a', state: 'multi', tone: 'you', at: n, ...over });
  const cases = [
    ['a first draw is still', [null, at(1), 0], { slide: '', pop: false }],
    ['the same chip again is still', [at(1), at(1), 0], { slide: '', pop: false }],
    ['next slides in from the right', [at(1), at(2), 1], { slide: 'next', pop: false }],
    ['back slides in from the left', [at(2), at(1), -1], { slide: 'back', pop: false }],
    ['round the end is still the side it came from', [at(2), at(1), 1], { slide: 'next', pop: false }],
    ['an ask that went away without a step does not slide', [at(2), at(1), 0], { slide: '', pop: false }],
    ['another tone pops the dot', [at(0, { state: 'work', tone: 'work' }), at(0, { state: 'turn', tone: 'you' }), 0], { slide: '', pop: true }],
    ['another state of one tone pops the dot', [at(0, { state: 'turn' }), at(0, { state: 'hand' }), 0], { slide: '', pop: true }],
    ['another workspace is a new chip, still', [at(1, { tone: 'work' }), at(1, { path: '/w/b' }), 1], { slide: '', pop: false }],
  ];
  for (const [label, args, want] of cases) assert.deepStrictEqual(u.chipMotion(...args), want, label);
});

test('primaryFor and statusLine: a ticket no session was ever started for starts, and is no stop', () => {
  const fresh = { key: 'PROJ-9', kind: 'ticket', state: 'idle', ticket: { status: 'research', sessions: [] } };
  assert.strictEqual(u.primaryFor(fresh, { loaded: true, session: null }), 'start');
  assert.strictEqual(u.primaryFor(fresh, { pending: 'none' }), 'start');
  assert.strictEqual(u.isGone(fresh, { loaded: true, session: null }), false);
  assert.strictEqual(u.statusLine(fresh, { pending: 'none' }).state, 'idle');
  const ended = { ...fresh, ticket: { status: 'research', sessions: [{ name: 'PROJ-9-1', state: 'exited' }] } };
  assert.strictEqual(u.primaryFor(ended, { loaded: true, session: null }), 'resume');
});

test('primaryFor: a stopped agent the server says Resume cannot continue starts again instead', () => {
  const gone = cant => item('implement', { state: 'idle', ticket: { status: 'implementing', resumeCant: cant, resumeWhy: 'why' } });
  for (const [name, data] of [['no session left', { loaded: true, session: null }], ['to start, exited', { pending: 'exited' }],
    ['dead pane', { activity: activity({ dead: true, exitReason: 'status 1' }) }], ['dead pane, signed out', { activity: activity({ dead: true, exitReason: 'oauth token expired' }) }]]) {
    assert.strictEqual(u.primaryFor(gone('no-directory'), data), 'start', `directory gone, ${name}`);
    assert.strictEqual(u.primaryFor(gone('no-session'), data), 'start', `no conversation, ${name}`);
    assert.notStrictEqual(u.primaryFor(gone(''), data), 'start', `resumable, ${name}`);
  }
});
