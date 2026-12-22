// Tests for web/agentutil.js, the Agent tab's pure helpers, the cards worded as the profile has the
// ticket tool, Jira, GitHub and the operations (the example's, test/fixtures/profile.json, and
// profile-off.json with none of them). Run with: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const a = require('../web/agentutil.js');
const P = require('../web/profile.js');

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');
const ON = JSON.parse(read('test', 'fixtures', 'profile.json'));
const OFF = JSON.parse(read('test', 'fixtures', 'profile-off.json'));

test.beforeEach(() => P.set(ON));
test.afterEach(() => P.reset());

const block = json => '```cb-action\n' + json + '\n```';

test('checks and normalizes each action', () => {
  assert.deepStrictEqual(a.checkAction({ action: 'set_status', key: 'proj-12', status: 'parked', extra: 'ignored' }),
    { action: { action: 'set_status', key: 'PROJ-12', status: 'parked' } });
  assert.deepStrictEqual(a.checkAction({ action: 'start_ticket', key: 'nt-fix-login', lane: 'implementing', model: ' opus ', effort: 'high', extra: '  be quick ' }),
    { action: { action: 'start_ticket', key: 'nt-fix-login', lane: 'implementing', model: 'opus', effort: 'high', extra: 'be quick' } });
  assert.deepStrictEqual(a.checkAction({ action: 'start_no_ticket', title: ' Fix\tlogin ', acs: ['- R-01: works', '', 'still works'], start: false }),
    { action: { action: 'start_no_ticket', title: 'Fix login', acs: ['works', 'still works'], start: false } });
  assert.deepStrictEqual(a.checkAction({ action: 'start_no_ticket', title: 'x', acs: 'one\ntwo' }).action.acs, ['one', 'two']);
  assert.deepStrictEqual(a.checkAction({ action: 'refresh', key: 'X-1' }), { action: { action: 'refresh' } });
  for (const action of ['clean_up', 'archive', 'open_ticket', 'attach']) assert.deepStrictEqual(a.checkAction({ action, key: 'AB-1' }), { action: { action, key: 'AB-1' } });
});

test('picks the side of the dialog to fill in', () => {
  assert.strictEqual(a.checkAction({ action: 'prefill_new_session', title: 'Fix login', acs: ['works'] }).action.mode, 'local');
  assert.strictEqual(a.checkAction({ action: 'prefill_new_session', key: 'PROJ-1' }).action.mode, 'jira');
  assert.strictEqual(a.checkAction({ action: 'prefill_new_session' }).action.mode, 'jira');
  assert.strictEqual(a.checkAction({ action: 'prefill_new_session', mode: 'local', key: 'PROJ-1' }).action.mode, 'local');
});

test('takes a review effort on the actions that start a ticket session or fill in its dialog', () => {
  for (const action of ['start_ticket', 'start_no_ticket', 'prefill_new_session']) {
    const raw = { action, key: 'PROJ-1', title: 'Fix login' };
    if (action === 'start_ticket') delete raw.title;
    if (action === 'start_no_ticket') delete raw.key;
    for (const review of ['auto', 'light', 'medium', 'high', 'max']) assert.strictEqual(a.checkAction({ ...raw, review }).action.review, review, `${action} ${review}`);
    assert.strictEqual(a.checkAction({ ...raw, review: '' }).action.review, undefined, `${action}: none`);
    assert.strictEqual(a.checkAction({ ...raw, review: 'thorough' }).error, 'review "thorough" is not one of auto, light, medium, high, max', action);
    assert.ok(a.checkAction({ ...raw, review: 'xhigh' }).error, `${action}: an effort is no review effort`);
  }
  const rows = a.actionDetails({ action: 'start_ticket', key: 'PROJ-1', model: 'opus', review: 'light' });
  assert.deepStrictEqual(rows.slice(-2), [['Model', 'opus'], ['Review', 'light', 'The lightest review, for trivial changes such as copy or a colour']]);
  P.set({ ...ON, texts: { ...ON.texts, 'ui.review_max': 'Every check on the whole change' } });
  assert.deepStrictEqual(a.actionDetails({ action: 'start_no_ticket', title: 'Fix login', review: 'max' }).at(-1), ['Review', 'max', 'Every check on the whole change'],
    'the profile words what a level runs');
  assert.deepStrictEqual(a.actionDetails({ action: 'prefill_new_session', mode: 'jira', review: 'auto' }).at(-1),
    ['Review', 'auto', "The session picks the review from the change's risk"]);
  assert.ok(!a.actionDetails({ action: 'start_ticket', key: 'PROJ-1' }).some(([k]) => k === 'Review'), 'no row without one');
});

test('takes the plan options on the actions that start a ticket session or fill in its dialog, a planner effort its planner\'s', () => {
  for (const action of ['start_ticket', 'start_no_ticket', 'prefill_new_session']) {
    const raw = { action, key: 'PROJ-1', title: 'Fix login' };
    if (action === 'start_ticket') delete raw.title;
    if (action === 'start_no_ticket') delete raw.key;
    const all = a.checkAction({ ...raw, plan: 'max', planner: 'codex', planner_effort: 'ultra' }).action;
    assert.deepStrictEqual([all.plan, all.planner, all.planner_effort], ['max', 'codex', 'ultra'], action);
    assert.strictEqual(a.checkAction({ ...raw, planner: 'fable', planner_effort: 'xhigh' }).action.planner_effort, 'xhigh', action);
    assert.strictEqual(a.checkAction({ ...raw, plan: 'deep' }).error, 'plan "deep" is not one of auto, light, medium, high, max', action);
    assert.strictEqual(a.checkAction({ ...raw, planner: 'gemini' }).error, 'planner "gemini" is not one of session, fable, codex', action);
    assert.strictEqual(a.checkAction({ ...raw, planner: 'fable', planner_effort: 'ultra' }).error, 'planner_effort "ultra" is not one of fable\'s: low, medium, high, xhigh, max', action);
    for (const planner of [undefined, 'session']) {
      assert.strictEqual(a.checkAction({ ...raw, planner, planner_effort: 'high' }).error,
        'planner_effort "high" takes a planner, fable or codex: the session plans at its own effort', `${action} ${planner}`);
    }
  }
  const rows = a.actionDetails({ action: 'start_ticket', key: 'PROJ-1', model: 'opus', plan: 'high', planner: 'codex', planner_effort: 'xhigh', review: 'light' });
  assert.deepStrictEqual(rows.slice(-4), [['Model', 'opus'], ['Planner', 'codex at xhigh'], ['Plan', 'high', 'Parallel research across the repos and a self-critique of the plan'],
    ['Review', 'light', 'The lightest review, for trivial changes such as copy or a colour']]);
  assert.ok(!a.actionDetails({ action: 'start_ticket', key: 'PROJ-1' }).some(([k]) => k === 'Plan' || k === 'Planner'), 'no rows without them');
});

test('refuses what is no known action, or lacks or botches a field', () => {
  const bad = [
    null, [], 'set_status', {}, { action: 'rm_rf' }, { action: 'toString' }, { action: '__proto__' },
    { action: 'set_status', key: 'PROJ-1' }, { action: 'set_status', key: 'PROJ-1', status: 'shipped' },
    { action: 'set_status', key: 'not a key', status: 'done' }, { action: 'archive', key: 'NT-12x' }, { action: 'archive' },
    { action: 'start_ticket', key: 'AB-1', lane: 'done' }, { action: 'start_ticket', key: 'AB-1', effort: 'extreme' },
    { action: 'start_ticket', key: 'AB-1', model: 'opus; rm -rf ~' }, { action: 'start_ticket', key: 'AB-1', extra: 'x'.repeat(9000) },
    { action: 'start_no_ticket' }, { action: 'start_no_ticket', title: '   ' }, { action: 'start_no_ticket', title: 'x'.repeat(201) },
    { action: 'start_no_ticket', title: 'x', acs: Array.from({ length: 31 }, (_, i) => 'c' + i) }, { action: 'start_no_ticket', title: 'x', start: 'yes' },
  ];
  for (const raw of bad) assert.ok(a.checkAction(raw).error, JSON.stringify(raw));
  assert.strictEqual(a.checkAction({ action: 'set_status', key: 'AB-1' }).error,
    'It has no "status", which it needs: one of todo, research, implementing, verifying, awaiting-review, pr-open, in-review, merged, done, parked');
  assert.strictEqual(a.checkAction({ action: 'set_status', key: 'AB-1', status: 'shipped' }).error,
    'status "shipped" is not one of todo, research, implementing, verifying, awaiting-review, pr-open, in-review, merged, done, parked');
  assert.strictEqual(a.checkAction({ action: 'rm_rf' }).error, 'Workbench offers no action "rm_rf" in this chat');
  assert.strictEqual(a.checkAction([]).error, 'The proposal is not one JSON object');
});

test('splits an answer into Markdown and proposals, counting every block', () => {
  const answer = 'PROJ-7 is quiet.\n\n' + block('{"action": "set_status", "key": "PROJ-7", "status": "parked"}') +
    '\n\nAnd this one is broken:\n\n' + block('{"action": "set_status",') + '\nThen refresh.\n\n' + block('{"action":"refresh"}');
  const segs = a.parseAnswer(answer);
  assert.deepStrictEqual(segs.map(s => s.kind), ['md', 'action', 'md', 'refused', 'md', 'action']);
  assert.deepStrictEqual(segs[1], { kind: 'action', index: 0, action: { action: 'set_status', key: 'PROJ-7', status: 'parked' } });
  assert.deepStrictEqual(segs[3], { kind: 'refused', index: 1, raw: '{"action": "set_status",', parsed: undefined, name: '', error: 'The proposal is not one JSON object' });
  assert.deepStrictEqual([segs[2].text, segs[4].text], ['\nAnd this one is broken:\n', 'Then refresh.\n']);
  assert.deepStrictEqual(segs[5], { kind: 'action', index: 2, action: { action: 'refresh' } });
  assert.deepStrictEqual(a.actionAt(answer, 2), { action: 'refresh' });
  assert.strictEqual(a.actionAt(answer, 1), null);
  assert.strictEqual(a.actionAt(answer, 3), null);
});

test('refuses unknown and malformed blocks, saying why, in a question\'s chat too', () => {
  const answer = block('{"action": "deploy", "key": "AB-1"}') + '\n' + block('not json ``` at all');
  assert.deepStrictEqual(a.parseAnswer(answer), [
    { kind: 'refused', index: 0, raw: '{"action": "deploy", "key": "AB-1"}', parsed: { action: 'deploy', key: 'AB-1' }, name: 'deploy', error: 'Workbench offers no action "deploy" in this chat' },
    { kind: 'refused', index: 1, raw: 'not json ``` at all', parsed: undefined, name: '', error: 'The proposal is not one JSON object' },
  ]);
  assert.deepStrictEqual(a.parseAnswer(answer, { scope: 'main', root: '/w/main', question: true }).map(s => [s.kind, s.error]),
    [['refused', 'Workbench offers no action "deploy" in this chat'], ['refused', 'The proposal is not one JSON object']]);
});

test('leaves other code alone, cb-action blocks inside it too', () => {
  const answer = 'Example:\n\n````markdown\n' + block('{"action":"refresh"}') + '\n````\n\n~~~js\nconst x = 1;\n~~~';
  assert.deepStrictEqual(a.parseAnswer(answer), [{ kind: 'md', text: answer }]);
  assert.deepStrictEqual(a.parseAnswer('~~~cb-action\n{"action":"refresh"}\n~~~').map(s => s.kind), ['action']);
  assert.deepStrictEqual(a.parseAnswer('```CB-Action  \n{"action":"refresh"}\n```').map(s => s.kind), ['action']);
});

test('holds back a proposal still streaming, and takes a last one left open once done', () => {
  const partial = 'Park it?\n\n```cb-action\n{"action": "set_status", "key"';
  assert.deepStrictEqual(a.parseAnswer(partial, { streaming: true }), [{ kind: 'md', text: 'Park it?\n' }, { kind: 'pending', index: 0 }]);
  assert.deepStrictEqual(a.parseAnswer('```cb-action\n{"action": "refresh"}', {}).map(s => s.kind), ['action']);
  assert.deepStrictEqual(a.parseAnswer(partial).map(s => s.kind), ['md', 'refused'], 'done, the block left open is refused');
  assert.deepStrictEqual(a.parseAnswer(''), []);
  assert.deepStrictEqual(a.parseAnswer('\r\nhi\r\n'), [{ kind: 'md', text: '\nhi\n' }]);
});

test('words each action for its card', () => {
  const cases = [
    [{ action: 'start_ticket', key: 'PROJ-1', lane: 'implementing', model: 'opus', extra: 'be\nquick' }, 'Start a session for PROJ-1 and move it to Implementing', 'Start session',
      [['Runs', '/ticket:ticket PROJ-1 in a new tmux session, PROJ-1-<n>'], ['Lane', 'Implementing'], ['Model', 'opus'], ['Instructions', 'be quick']]],
    [{ action: 'start_no_ticket', title: 'Fix login', acs: ['works', 'fast'], start: false }, 'Create the no-ticket item “Fix login” and put it in To Do', 'Add to To Do',
      [['Session', 'none yet: it waits in To Do'], ['Criteria', ['R-01 works', 'R-02 fast']]]],
    [{ action: 'start_no_ticket', title: 'Fix login' }, 'Create the no-ticket item “Fix login” and start its session', 'Create & Start', [['Session', '/ticket:ticket on its new nt- key']]],
    [{ action: 'set_status', key: 'AB-1', status: 'awaiting-review' }, 'Move AB-1 to Awaiting review', 'Move', [['Runs', 'tix set AB-1 status awaiting-review']]],
    [{ action: 'set_status', key: 'AB-1', status: 'merged' }, 'Move AB-1 to Ready to Ship', 'Move',
      [['Runs', 'tix set AB-1 status merged'], ['Jira', 'first moves AB-1 to Ready to Ship; if Jira cannot, you are asked before the card moves']]],
    [{ action: 'set_status', key: 'nt-fix-login', status: 'merged' }, 'Move nt-fix-login to Ready to Ship', 'Move', [['Runs', 'tix set nt-fix-login status merged']]],
    [{ action: 'set_status', key: 'AB-1', status: 'todo' }, 'Move AB-1 to To Do', 'Back to To Do…',
      [['Opens', 'Back to To Do, which shows what goes before anything does']]],
    [{ action: 'refresh' }, 'Refresh the board', 'Refresh', [['Does', 'Pulls To Do, PRs, CI and Jira status, then moves the issues of the merged tickets on to Ready to Ship in Jira, and those of the tickets it moves into review on to In Review, and closes out those Done in Jira']]],
    [{ action: 'clean_up', key: 'AB-1' }, 'Clean up AB-1', 'Clean up…', [['Opens', 'The Clean up dialog, which shows what goes before anything does']]],
    [{ action: 'archive', key: 'AB-1' }, 'Archive AB-1', 'Archive', [['Runs', 'tix archive AB-1']]],
    [{ action: 'open_ticket', key: 'AB-1' }, "Show AB-1's details", 'Show details', []],
    [{ action: 'attach', key: 'AB-1' }, 'Open AB-1 and its terminal', 'Attach', []],
    [{ action: 'prefill_new_session', mode: 'local', title: 'Fix login', guidance: 'x'.repeat(300) }, 'New no-ticket item “Fix login”', 'Open Dialog…',
      [['Opens', 'The New ticket workspace dialog, filled in, for you to finish'], ['Guidance', 'x'.repeat(239) + '…']]],
    [{ action: 'prefill_new_session', mode: 'jira' }, 'New ticket session', 'Open Dialog…', [['Opens', 'The New ticket workspace dialog, filled in, for you to finish']]],
  ];
  for (const [action, title, apply, details] of cases) {
    assert.strictEqual(a.actionTitle(action), title);
    assert.strictEqual(a.applyLabel(action), apply);
    assert.deepStrictEqual(a.actionDetails(action), details, title);
  }
  assert.deepStrictEqual(['clean_up', 'open_ticket', 'attach', 'prefill_new_session', 'set_status', 'start_ticket', 'archive'].map(x => a.isView({ action: x })),
    [true, true, true, true, false, false, false]);
  assert.deepStrictEqual(['todo', 'parked'].map(status => a.isView({ action: 'set_status', key: 'AB-1', status })), [true, false]);
});

test('words each action for its card without a ticket tool, Jira or GitHub, the ticket prompt built in', () => {
  P.set(OFF);
  const board = { scope: 'board', jiraMove: true };
  const cases = [
    [{ action: 'start_ticket', key: 'PROJ-1', model: 'opus' }, 'Start session', [['Runs', 'the built-in ticket prompt for PROJ-1 in a new tmux session, PROJ-1-<n>'], ['Model', 'opus']]],
    [{ action: 'start_no_ticket', title: 'Fix login' }, 'Create & Start', [['Session', 'the built-in ticket prompt on its new nt- key']]],
    [{ action: 'start_no_ticket', title: 'Fix login', start: false }, 'Add to To Do', [['Session', 'none yet: it waits in To Do']]],
    [{ action: 'set_status', key: 'AB-1', status: 'merged' }, 'Move', []],
    [{ action: 'set_status', key: 'AB-1', status: 'todo' }, 'Back to To Do…', [['Opens', 'Back to To Do']]],
    [{ action: 'refresh' }, 'Refresh', [['Does', 'Reads the board again']]],
    [{ action: 'clean_up', key: 'AB-1' }, 'Clean up…', [['Opens', 'The Clean up dialog']]],
    [{ action: 'archive', key: 'AB-1' }, 'Archive', []],
    [{ action: 'gh_pr_ready', repo: 'acme/web', number: 255 }, 'Mark Ready', []],
  ];
  for (const [action, apply, details] of cases) {
    assert.strictEqual(a.applyLabel(action), apply, action.action);
    assert.deepStrictEqual(a.actionDetails(action, board), details, action.action);
  }
  assert.strictEqual(a.actionTitle({ action: 'set_status', key: 'AB-1', status: 'merged' }), 'Move AB-1 to Merged');
  assert.deepStrictEqual(a.actionDetails({ action: 'start_ticket', key: 'PROJ-1' }, { scope: 'today' }), [['Runs', 'the built-in ticket prompt for PROJ-1 in a new tmux session, PROJ-1-<n>']],
    'no Jira row beside Today');
});

test('words the to-do lane and the start status as the profile names them, not as the defaults do', () => {
  P.set({ ...ON, lanes: { ...ON.lanes, todo: 'Backlog' }, jira: { ...ON.jira, reopenStatus: 'Backlog', startStatus: 'Doing' } });
  const item = { action: 'start_no_ticket', title: 'Fix login', start: false }, back = { action: 'set_status', key: 'AB-1', status: 'todo' };
  assert.deepStrictEqual([a.actionTitle(item), a.applyLabel(item), a.actionDetails(item)],
    ['Create the no-ticket item “Fix login” and put it in Backlog', 'Add to Backlog', [['Session', 'none yet: it waits in Backlog']]]);
  assert.deepStrictEqual([a.actionTitle(back), a.applyLabel(back), a.actionDetails(back)],
    ['Move AB-1 to Backlog', 'Back to Backlog…', [['Opens', 'Back to Backlog, which shows what goes before anything does']]]);
  const start = a.actionDetails({ action: 'start_ticket', key: 'PROJ-1031' }, { scope: 'board', jiraMove: true });
  assert.ok(start.some(([k, v]) => k === 'Jira' && /from Backlog to Doing/.test(v)), JSON.stringify(start));
});

test('offers none of the ticket tool\'s writes without one, saying so; a session starts in no lane then', () => {
  P.set(OFF);
  const board = { scope: 'board' };
  for (const action of [{ action: 'set_status', key: 'AB-1', status: 'merged' }, { action: 'archive', key: 'AB-1' }, { action: 'clean_up', key: 'AB-1' },
    { action: 'start_no_ticket', title: 'Fix login' }]) {
    assert.deepStrictEqual(a.checkAction(action, board), { error: `Workbench offers no action "${action.action}" in this chat: the ticket tool is off here` }, action.action);
  }
  assert.deepStrictEqual(a.checkAction({ action: 'start_ticket', key: 'PROJ-1', lane: 'implementing' }, board), { action: { action: 'start_ticket', key: 'PROJ-1' } },
    'no lane to move it to');
  P.set(ON);
  assert.deepStrictEqual(a.checkAction({ action: 'archive', key: 'AB-1' }, board), { action: { action: 'archive', key: 'AB-1' } });
  assert.deepStrictEqual(a.checkAction({ action: 'start_ticket', key: 'PROJ-1', lane: 'implementing' }, board), { action: { action: 'start_ticket', key: 'PROJ-1', lane: 'implementing' } });
});

test('the chat menu offers a no-ticket item only while a ticket tool keeps the ledger it goes in', () => {
  assert.deepStrictEqual(a.sessionItems(), [{ dialog: 'jira', label: 'New ticket workspace…' }, { dialog: 'local', label: 'New no-ticket item…' }]);
  P.set(OFF);
  assert.deepStrictEqual(a.sessionItems(), [{ dialog: 'jira', label: 'New ticket workspace…' }]);
});

test('offers no write to Jira or GitHub while Workbench has it off, saying so', () => {
  const comment = { action: 'jira_comment', key: 'PROJ-1', body: 'Done.' }, ready = { action: 'gh_pr_ready', repo: 'acme/api', number: 175 };
  P.set(OFF);
  assert.deepStrictEqual(a.checkAction(comment), { error: 'Workbench offers no action "jira_comment" in this chat: Jira is off here' });
  assert.deepStrictEqual(a.checkAction(ready, { scope: 'today' }), { error: 'Workbench offers no action "gh_pr_ready" in this chat: GitHub is off here' });
  P.set({ ...OFF, features: { ...OFF.features, jira: true } });
  assert.deepStrictEqual(a.checkAction(comment), { action: comment }, 'Jira on, GitHub off');
  assert.match(a.checkAction(ready).error, /: GitHub is off here$/);
});

test('names the profile\'s example of a Jira key, and checks a create by the Team field it names', () => {
  P.set({ ...ON, examples: { issueKey: 'ACME-7', project: 'ACME' } });
  assert.strictEqual(a.checkAction({ action: 'jira_comment', body: 'x' }).error, 'It has no "key", which it needs: a Jira key such as ACME-7');
  assert.strictEqual(a.checkAction({ action: 'jira_create', type: 'Task', summary: 'x' }).error, 'It has no "project", which it needs: a Jira project\'s key, such as ACME');
  assert.strictEqual(a.checkAction({ action: 'jira_update', key: 'PROJ-1', parent: 'x' }).error, 'parent "x" is not a Jira key such as ACME-7, or none');
  const create = { action: 'jira_create', project: 'PROJ', type: 'Task', summary: 'x', team: 'default', fields: { customfield_10100: { id: '1' } } };
  P.set(ON);
  assert.strictEqual(a.checkAction(create).error, 'It sets the team twice, by team and by the Team field, customfield_10100: name it once');
  P.set({ ...ON, jira: { ...ON.jira, teamField: '' } });
  assert.deepStrictEqual(a.checkAction(create), { action: create }, 'no Team field named: nothing to check it by');
});

test('words the Jira moves of the workflow the profile has: the review and merged statuses each only when set', () => {
  const noReview = { ...ON, features: { ...ON.features, jiraReview: false }, jira: { ...ON.jira, reviewStatus: '' }, lanes: { ...ON.lanes, 'in-review': 'In review' } };
  P.set(noReview);
  assert.deepStrictEqual(a.actionDetails({ action: 'gh_pr_ready', repo: 'acme/web', number: 255 }), [['Then', 'Its ticket, if any, moves to In review once none of its PRs is a draft']]);
  assert.deepStrictEqual(a.actionDetails({ action: 'set_status', key: 'PROJ-1031', status: 'in-review' }), [['Runs', 'tix set PROJ-1031 status in-review']], 'no Jira move');
  assert.deepStrictEqual(a.actionDetails({ action: 'refresh' }),
    [['Does', 'Pulls To Do, PRs, CI and Jira status, then moves the issues of the merged tickets on to Ready to Ship in Jira, and closes out those Done in Jira']]);
  P.set({ ...noReview, jira: { ...noReview.jira, mergedStatus: '' } });
  assert.deepStrictEqual(a.actionDetails({ action: 'refresh' }), [['Does', 'Pulls To Do, PRs, CI and Jira status, then closes out those Done in Jira']]);
  P.set({ ...ON, jira: { ...ON.jira, mergedStatus: '' } });
  assert.deepStrictEqual(a.actionDetails({ action: 'refresh' }),
    [['Does', 'Pulls To Do, PRs, CI and Jira status, then moves the issues of the tickets it moves into review on to In Review in Jira, and closes out those Done in Jira']]);
  P.set({ ...ON, features: { ...ON.features, github: false } });
  assert.deepStrictEqual(a.actionDetails({ action: 'refresh' }),
    [['Does', 'Pulls To Do and Jira status, then moves the issues of the merged tickets on to Ready to Ship in Jira, and those of the tickets it moves into review on to In Review, and closes out those Done in Jira']]);
  P.set({ ...ON, features: { ...ON.features, jira: false } });
  assert.deepStrictEqual(a.actionDetails({ action: 'refresh' }), [['Does', 'Pulls PRs and CI']], 'GitHub alone');
  P.set({ ...OFF, features: { ...OFF.features, github: true } });
  assert.deepStrictEqual(a.actionDetails({ action: 'refresh' }), [['Does', 'Reads the board again']], 'no ticket tool: a refresh reads nothing of GitHub');
  P.set({ ...OFF, features: { ...OFF.features, jira: true, github: true } });
  assert.deepStrictEqual(a.actionDetails({ action: 'refresh' }), [['Does', 'Pulls To Do']], 'no ticket tool: a refresh fetches the to-do lane alone');
});

test('finds what became of each proposal, an outcome not sent yet last', () => {
  const msgs = [
    { id: 'aaaa0001', role: 'assistant', text: '' },
    { role: 'applied', ref: 'aaaa0001.0', ok: false, text: 'twg failed' },
    { role: 'applied', ref: 'aaaa0001.0', ok: true, text: 'moved' },
    { role: 'applied', ref: 'aaaa0001.1', ok: false, dismissed: true, text: '' },
    { role: 'applied', ref: 'aaaa0001.4', ok: false, applying: true, text: '' },
    { role: 'applied', ref: 'aaaa0001.5', ok: false, refused: true, text: 'The proposal is not one JSON object' },
  ];
  const got = a.outcomes(msgs, [{ ref: 'aaaa0001.2', ok: true, result: 'archived' }, { ref: 'aaaa0001.3', ok: true, dismissed: true },
    { ref: 'aaaa0001.6', ok: false, refused: true, dismissed: true, result: 'bad' }]);
  const o = (ok, text, more = {}) => ({ ok, text, dismissed: false, applying: false, refused: false, ...more });
  assert.deepStrictEqual([...got], [
    ['aaaa0001.0', o(true, 'moved')],
    ['aaaa0001.1', o(false, '', { dismissed: true })],
    ['aaaa0001.4', o(false, '', { applying: true })],
    ['aaaa0001.5', o(false, 'The proposal is not one JSON object', { refused: true })],
    ['aaaa0001.2', o(true, 'archived')],
    ['aaaa0001.3', o(false, '', { dismissed: true })],
    ['aaaa0001.6', o(false, 'bad', { dismissed: true, refused: true })],
  ]);
  assert.strictEqual(a.refOf('aaaa0001', 2), 'aaaa0001.2');
  assert.deepStrictEqual([a.cardState(null, true), a.cardState(null, false), a.cardState(got.get('aaaa0001.0')), a.cardState(got.get('aaaa0001.1')),
    a.cardState({ ok: false, text: 'no' }), a.cardState(got.get('aaaa0001.4'), false), a.cardState(got.get('aaaa0001.5')), a.cardState(got.get('aaaa0001.6'))],
  ['busy', 'ready', 'done', 'dismissed', 'failed', 'busy', 'refused', 'dismissed'], 'a write its route runs, here or elsewhere, is busy; a refusal told, refused');
});

test('tells how the last turn ended', () => {
  const q = { role: 'user', text: 'q' }, ok = { role: 'assistant', text: 'a' }, out = { role: 'applied', ref: 'x.0' };
  assert.strictEqual(a.lastTurn({ running: true, messages: [q] }), 'running');
  assert.strictEqual(a.lastTurn({ messages: [q] }), 'lost');
  assert.strictEqual(a.lastTurn({ messages: [q, ok, out] }), '');
  assert.strictEqual(a.lastTurn({ messages: [q, { role: 'assistant', error: 'stopped' }, out] }), 'stopped');
  assert.strictEqual(a.lastTurn({ messages: [q, { role: 'assistant', error: 'claude failed: x' }] }), 'failed');
  assert.strictEqual(a.lastTurn({ messages: [] }), '');
  assert.strictEqual(a.lastTurn(null), '');
});

test('titles a conversation by its first question', () => {
  assert.strictEqual(a.titleOf({ title: 'Mine', messages: [{ role: 'user', text: 'q' }] }), 'Mine');
  assert.strictEqual(a.titleOf({ messages: [{ role: 'applied' }, { role: 'user', text: '  What needs\tmy attention?\nand more' }] }), 'What needs my attention?');
  assert.strictEqual(a.titleOf({ messages: [] }), 'New chat');
  assert.strictEqual(a.titleOf(null), 'New chat');
  assert.strictEqual(a.titleFromText('word '.repeat(20)), 'word '.repeat(14) + 'word…');
  assert.strictEqual([...a.titleFromText('y'.repeat(100))].length, 80);
});

test('finds the keys the board knows in text', () => {
  const known = a.knownKeys({ tickets: [{ key: 'PROJ-12' }, { key: 'nt-fix-login' }], todo: { issues: [{ key: 'PROJ-20' }] }, untracked: { issues: [{ key: 'OPS-3' }] } });
  assert.deepStrictEqual([...known], ['PROJ-12', 'nt-fix-login', 'PROJ-20', 'OPS-3']);
  assert.deepStrictEqual(a.keySpans('PROJ-12 waits; nt-fix-login and UTF-8, XPROJ-12 and PROJ-123 do not. (PROJ-20)', known), [
    { key: 'PROJ-12' }, { text: ' waits; ' }, { key: 'nt-fix-login' }, { text: ' and UTF-8, XPROJ-12 and PROJ-123 do not. (' }, { key: 'PROJ-20' }, { text: ')' },
  ]);
  assert.deepStrictEqual(a.keySpans('nothing here', known), [{ text: 'nothing here' }]);
  assert.deepStrictEqual(a.keySpans('', known), [{ text: '' }]);
  assert.deepStrictEqual(a.knownKeys(null), new Set());
});

test('turns tool calls into progress lines', () => {
  assert.deepStrictEqual(a.toolLog([{ name: 'Read', detail: 'x.json' }, null, { name: 'Grep', detail: 'TODO', path: 'worker', glob: '*.go' }]), [
    { kind: 'tool', name: 'Read', detail: 'x.json', path: '', glob: '' }, { kind: 'tool', name: 'Grep', detail: 'TODO', path: 'worker', glob: '*.go' },
  ]);
  assert.deepStrictEqual(a.toolLog(undefined), []);
});

test('offers each agent its own efforts, its default aside', () => {
  assert.deepStrictEqual(a.AGENTS, ['claude', 'codex']);
  assert.deepStrictEqual(a.effortsOf('claude'), ['low', 'medium', 'high', 'xhigh', 'max']);
  assert.deepStrictEqual(a.effortsOf('codex'), ['low', 'medium', 'high', 'xhigh', 'max', 'ultra']);
  assert.deepStrictEqual(a.effortsOf('gpt'), a.effortsOf('claude'));
  assert.deepStrictEqual([a.agentOf('codex'), a.agentOf('Codex'), a.agentOf(undefined)], ['codex', 'claude', 'claude']);
  assert.deepStrictEqual([a.agentLabel('codex'), a.agentLabel('claude'), a.agentLabel('')], ['Codex', 'Claude', 'Claude']);
  assert.deepStrictEqual([a.effortOf('codex', 'ultra'), a.effortOf('claude', 'ultra'), a.effortOf('claude', 'max'), a.effortOf('codex', 'minimal')], ['ultra', '', 'max', '']);
  // Z7-14: an effort's name in a menu, sentence case as New ticket session's Effort row; '' is Default
  assert.deepStrictEqual(['', ...a.effortsOf('codex')].map(a.effortLabel), ['Default', 'Low', 'Medium', 'High', 'X-high', 'Max', 'Ultra']);
});

test('chips: the board\'s, and a workspace\'s by what it has', () => {
  const board = a.chips('board');
  assert.deepStrictEqual(board.map(c => c.ask || c.dialog), ['What needs my attention?', 'jira', 'local', 'Explain the Jira mismatches', "What's blocked or stale?"]);
  assert.deepStrictEqual(a.chips(''), board);
  P.set(OFF);
  assert.deepStrictEqual(a.chips('board').map(c => c.ask || c.dialog), ['What needs my attention?', 'jira', "What's blocked or stale?"],
    'no no-ticket item without a ticket tool, and no Jira mismatches without Jira');
  P.set({ ...ON, features: { ...ON.features, jira: false } });
  assert.deepStrictEqual(a.chips('board').map(c => c.ask || c.dialog), ['What needs my attention?', 'jira', 'local', "What's blocked or stale?"], 'Jira off');
  P.set({ ...ON, features: { ...ON.features, ticketTool: false } });
  assert.deepStrictEqual(a.chips('board').map(c => c.ask || c.dialog), ['What needs my attention?', 'jira', 'Explain the Jira mismatches', "What's blocked or stale?"], 'the ticket tool off');
  P.set(ON);
  assert.deepStrictEqual(a.chips('proj-12').map(c => c.ask), ['Summarize my changes', 'Review my changes']);
  assert.deepStrictEqual(a.chips('proj-12', { key: 'PROJ-12', file: 'x.go', selection: true }).map(c => c.ask),
    ['Summarize my changes', 'Review my changes', "What's left on PROJ-12?", 'Explain this file', 'Explain the selection']);
  assert.deepStrictEqual(a.chips('web', { file: 'x.go' }).map(c => c.ask), ['Summarize my changes', 'Review my changes', 'Explain this file']);
});

test('says what a new chat\'s agent reads beside the board, Today and a workspace: Jira and GitHub while each is on, but in a task space', () => {
  assert.strictEqual(a.emptyText('proj-12', 'Claude'),
    "Claude reads the workspace's changes, its ticket, the file you have open, Jira and GitHub, and proposes actions as cards, there too. Nothing changes until you apply one.");
  assert.strictEqual(a.emptyText('task-rfc', 'Codex', { taskSpace: true }),
    "Codex reads the workspace's changes, its ticket and the file you have open, and proposes actions as cards. Nothing changes until you apply one.");
  assert.strictEqual(a.emptyText('board', 'Claude'),
    'Claude reads the board, the ledger and the plans behind it, Jira and GitHub, and proposes changes as cards, there too. Nothing changes until you apply one.');
  assert.strictEqual(a.emptyText('today', 'Codex'),
    'Codex reads your day, the board, Jira and GitHub, tells you how your day stands and proposes what to do as cards. Nothing changes until you apply one.');
  P.set(OFF);
  assert.strictEqual(a.emptyText('board', 'Claude'), 'Claude reads the board, the ledger and the plans behind it, and proposes changes as cards, there too. Nothing changes until you apply one.');
  assert.strictEqual(a.emptyText('today', 'Claude'),
    'Claude reads your day and the board, tells you how your day stands and proposes what to do as cards. Nothing changes until you apply one.');
  P.set({ ...ON, features: { ...ON.features, github: false } });
  assert.strictEqual(a.emptyText('board', 'Claude'), 'Claude reads the board, the ledger, the plans behind it and Jira, and proposes changes as cards, there too. Nothing changes until you apply one.');
  assert.ok(a.emptyText('today', 'Claude').startsWith('Claude reads your day, the board and Jira, tells you'));
  P.set({ ...ON, features: { ...ON.features, jira: false } });
  assert.strictEqual(a.emptyText('board', 'Claude'), 'Claude reads the board, the ledger, the plans behind it and GitHub, and proposes changes as cards, there too. Nothing changes until you apply one.');
  assert.strictEqual(a.emptyText('proj-12', 'Claude'),
    "Claude reads the workspace's changes, its ticket, the file you have open and GitHub, and proposes actions as cards, there too. Nothing changes until you apply one.");
  P.set(OFF);
  assert.strictEqual(a.emptyText('proj-12', 'Claude'), "Claude reads the workspace's changes, its ticket and the file you have open, and proposes actions as cards. Nothing changes until you apply one.");
});

test('says a new chat with full access does what it is asked, and Read-only keeps it to answers', () => {
  P.set(ON);
  assert.strictEqual(a.emptyText('proj-12', 'Claude', { full: true }),
    "Claude sees the workspace's changes, its ticket, the file you have open, Jira and GitHub, and does what you ask: " +
    'it edits files and runs commands here, and asks before anything others would see. Make the chat Read-only to keep it to answers and cards.');
  assert.ok(a.emptyText('task-rfc', 'Codex', { full: true, taskSpace: true }).startsWith("Codex sees the workspace's changes, its ticket and the file you have open, and does what you ask"));
  assert.ok(a.emptyText('board', 'Claude', { full: true }).startsWith('Claude sees the board, the ledger, the plans behind it, Jira and GitHub, and does what you ask'));
  assert.ok(a.emptyText('today', 'Claude', { full: true }).startsWith('Claude sees your day, the board, Jira and GitHub, and does what you ask'));
  P.set(OFF);
  assert.ok(a.emptyText('board', 'Claude', { full: true }).startsWith('Claude sees the board, the ledger and the plans behind it, and does what you ask'));
});

test('keeps a new chat that only reads among the views', () => {
  assert.deepStrictEqual(a.cleanViews({ 'new:proj-12': { readOnly: true, at: 3 }, 'new:board': { readOnly: 'yes', at: 2 } }), { 'new:proj-12': { readOnly: true, at: 3 } });
  const v = a.keepView({}, 'new:board', { readOnly: true }, 7);
  assert.deepStrictEqual([v, a.keepView(v, 'new:board', { readOnly: null }, 8)], [{ 'new:board': { readOnly: true, at: 7 } }, {}]);
});

test('checks a workspace\'s actions against its root and its ticket', () => {
  const ws = { scope: 'proj-12', root: '/w/PROJ-12', key: 'PROJ-12' };
  assert.deepStrictEqual(a.checkAction({ action: 'open_file', path: 'worker/./a.go', line: 42 }, ws), { action: { action: 'open_file', path: 'worker/a.go', line: 42 } });
  assert.deepStrictEqual(a.checkAction({ action: 'open_file', path: ' /w/PROJ-12/worker/a.go ', line: '7' }, ws), { action: { action: 'open_file', path: 'worker/a.go', line: 7 } });
  assert.deepStrictEqual(a.checkAction({ action: 'open_review', path: 'web/x.ts' }, ws), { action: { action: 'open_review', path: 'web/x.ts' } });
  assert.deepStrictEqual(a.checkAction({ action: 'set_status', key: 'proj-12', status: 'verifying' }, ws), { action: { action: 'set_status', key: 'PROJ-12', status: 'verifying' } });
  assert.deepStrictEqual(a.checkAction({ action: 'refresh' }, { ...ws, key: '' }), { action: { action: 'refresh' } });
  const bad = [
    { action: 'open_file' }, { action: 'open_file', path: '../PROJ-13/a.go' }, { action: 'open_file', path: 'a/../../b.go' }, { action: 'open_file', path: '/etc/passwd' },
    { action: 'open_file', path: '/w/PROJ-129/a.go' }, { action: 'open_file', path: 'a\nb' }, { action: 'open_file', path: 'x'.repeat(1025) }, { action: 'open_file', path: 7 },
    { action: 'open_file', path: 'a.go', line: 0 }, { action: 'open_file', path: 'a.go', line: 1.5 }, { action: 'open_file', path: 'a.go', line: 'ten' },
    { action: 'open_review', path: '..' }, { action: 'open_review', path: '.' },
    { action: 'set_status', key: 'PROJ-13', status: 'parked' }, { action: 'attach', key: 'OTHER-1' },
    { action: 'start_ticket', key: 'PROJ-12' }, { action: 'archive', key: 'PROJ-12' }, { action: 'clean_up', key: 'PROJ-12' },
  ];
  for (const raw of bad) assert.ok(a.checkAction(raw, ws).error, JSON.stringify(raw));
  assert.strictEqual(a.checkAction({ action: 'attach', key: 'PROJ-12' }, { ...ws, key: '' }).error, 'This workspace has no ticket');
  assert.strictEqual(a.checkAction({ action: 'set_status', key: 'PROJ-13', status: 'parked' }, ws).error, "PROJ-13 is not this workspace's ticket, PROJ-12");
  // its writes may name another issue, as the board's do, in a workspace of no ticket too
  assert.deepStrictEqual(a.checkAction({ action: 'jira_link', key: 'proj-12', target: 'PROJ-13', type: 'Blocks' }, ws), { action: { action: 'jira_link', key: 'PROJ-12', target: 'PROJ-13', type: 'Blocks' } });
  assert.deepStrictEqual(a.checkAction({ action: 'jira_comment', key: 'PROJ-7', body: 'Blocked by PROJ-12' }, { ...ws, key: '' }).action, { action: 'jira_comment', key: 'PROJ-7', body: 'Blocked by PROJ-12' });
  // the board takes none of them
  assert.ok(a.checkAction({ action: 'open_file', path: 'a.go' }).error);
  assert.ok(a.checkAction({ action: 'open_review', path: 'a.go' }, { scope: 'board' }).error);
  // without a root only paths from it pass
  assert.deepStrictEqual(a.checkAction({ action: 'open_file', path: 'a.go' }, { scope: 'x' }).action.path, 'a.go');
  assert.ok(a.checkAction({ action: 'open_file', path: '/w/a.go' }, { scope: 'x' }).error);
});

test('finds a workspace\'s proposals in its answers', () => {
  const ws = { scope: 'proj-12', root: '/w/PROJ-12', key: 'PROJ-12' };
  const answer = 'Look here:\n\n' + block('{"action": "open_file", "path": "main.go", "line": 6}') + '\n' + block('{"action": "start_ticket", "key": "PROJ-12"}');
  const segs = a.parseAnswer(answer, ws);
  assert.deepStrictEqual(segs.map(s => s.kind), ['md', 'action', 'refused']);
  assert.deepStrictEqual(segs[1].action, { action: 'open_file', path: 'main.go', line: 6 });
  assert.deepStrictEqual([segs[2].name, segs[2].error], ['start_ticket', 'Workbench offers no action "start_ticket" in this chat']);
  assert.deepStrictEqual(a.parseAnswer(answer, { ...ws, streaming: true }).map(s => s.kind), ['md', 'action', 'refused']);
  assert.deepStrictEqual(a.parseAnswer(answer).map(s => s.kind), ['md', 'refused', 'action'], 'the board refuses a workspace\'s open_file');
  assert.deepStrictEqual(a.actionAt(answer, 0, ws), { action: 'open_file', path: 'main.go', line: 6 });
  assert.strictEqual(a.actionAt(answer, 1, ws), null);
});

test('words a workspace\'s actions', () => {
  const ws = { scope: 'proj-12', root: '/w', key: 'AB-1' };
  const cases = [
    [{ action: 'open_file', path: 'worker/a.go', line: 42 }, 'Open worker/a.go:42', 'Open', [['Opens', 'The file in the editor, at line 42']]],
    [{ action: 'open_file', path: 'worker/a.go' }, 'Open worker/a.go', 'Open', [['Opens', 'The file in the editor']]],
    [{ action: 'open_review', path: 'web/x.ts' }, 'Review web/x.ts', 'Review', [['Opens', 'Its review tab: the diff against the base, change by change']]],
    [{ action: 'attach', key: 'AB-1' }, "Show AB-1's session in the terminal", 'Attach', []],
  ];
  for (const [action, title, apply, details] of cases) {
    assert.strictEqual(a.actionTitle(action, ws), title);
    assert.strictEqual(a.applyLabel(action), apply);
    assert.deepStrictEqual(a.actionDetails(action), details, title);
  }
  assert.strictEqual(a.actionTitle({ action: 'attach', key: 'AB-1' }), 'Open AB-1 and its terminal');
  assert.deepStrictEqual(['open_file', 'open_review'].map(x => a.isView({ action: x })), [true, true]);
});

test('finds the ticket of a workspace', () => {
  const data = { tickets: [{ key: 'PROJ-12', space: { path: '/ws/PROJ-12' } }, { key: 'nt-fix-login', space: { path: '' } }, { key: 'PROJ-9', space: { path: '/elsewhere/x' } }] };
  assert.strictEqual(a.workspaceKey(data, '/ws/PROJ-12/'), 'PROJ-12');
  assert.strictEqual(a.workspaceKey(data, '/elsewhere/x'), 'PROJ-9');
  assert.strictEqual(a.workspaceKey(data, '/ws/nt-fix-login'), 'nt-fix-login');
  assert.strictEqual(a.workspaceKey(data, '/ws/PROJ-13'), '');
  assert.strictEqual(a.workspaceKey(data, '/src/web'), '');
  assert.strictEqual(a.workspaceKey(null, '/ws/PROJ-13'), 'PROJ-13');
  assert.strictEqual(a.workspaceKey(data, '/ws/PROJ-12-stack/G4'), 'PROJ-12', 'a group of its stack');
  assert.strictEqual(a.workspaceKey(data, '/ws/nt-fix-login-stack/G1/'), 'nt-fix-login');
  assert.strictEqual(a.workspaceKey(null, '/ws/PROJ-13-stack/G2'), 'PROJ-13');
  assert.strictEqual(a.workspaceKey(data, '/ws/PROJ-12-stack'), '', 'the stack\'s own folder');
  assert.strictEqual(a.workspaceKey(null, '/src/web'), '');
  assert.strictEqual(a.workspaceKey(data, ''), '');
});

test('takes what the editor shows to a workspace\'s question', () => {
  const sel = { path: '/w/PROJ-12/worker/a.go', a: 4, b: 9, empty: false, selected: 'func a() {\n}\n' };
  assert.deepStrictEqual(a.editorContext(sel, '/w/PROJ-12', 'origin/main'), { file: 'worker/a.go', from: 4, to: 9, text: 'func a() {\n}\n', base: 'origin/main' });
  assert.deepStrictEqual(a.editorContext({ ...sel, empty: true }, '/w/PROJ-12/'), { file: 'worker/a.go' });
  assert.deepStrictEqual(a.editorContext({ ...sel, selected: '  \n' }, '/w/PROJ-12'), { file: 'worker/a.go' });
  assert.deepStrictEqual(a.editorContext({ ...sel, path: '/usr/lib/go/src/fmt/print.go' }, '/w/PROJ-12'), { file: '/usr/lib/go/src/fmt/print.go', from: 4, to: 9, text: 'func a() {\n}\n' });
  assert.strictEqual(a.editorContext({ ...sel, path: 'git:HEAD/x.go' }, '/w'), null);
  assert.strictEqual(a.editorContext(null, '/w'), null);
  const long = a.editorContext({ ...sel, selected: 'é'.repeat(a.SELECTION_MAX) }, '/w/PROJ-12');
  assert.strictEqual(new TextEncoder().encode(long.text).length, a.SELECTION_MAX);
  assert.strictEqual(long.text, 'é'.repeat(a.SELECTION_MAX / 2));
  assert.deepStrictEqual([a.contextLabel(long), a.contextLabel({ file: 'x.go', from: 3, to: 3 }), a.contextLabel({ file: 'x.go' }), a.contextLabel(null)],
    ['worker/a.go · lines 4–9', 'x.go · line 3', 'x.go', '']);
});

test('takes a change of a review tab to a question about it', () => {
  const diff = '@@ -3,2 +3,4 @@\n-old\n+new\n+more\n';
  assert.deepStrictEqual(a.changeContext({ workspace: '/w/PROJ-12', file: 'worker/./a.go', from: 3, to: 6, side: 'new', diff: diff + '\n\n' }, '/w/PROJ-12'),
    { file: 'worker/a.go', from: 3, to: 6, diff: diff.trimEnd() });
  assert.deepStrictEqual(a.changeContext({ file: '/w/PROJ-12/a.go', from: '8', side: 'old', diff }, '/w/PROJ-12/'), { file: 'a.go', from: 8, to: 8, side: 'old', diff: diff.trimEnd() });
  assert.deepStrictEqual(a.changeContext({ file: 'a.go', from: 9, to: 3, side: 'old', diff: '  ' }, '/w'), { file: 'a.go' }, 'lines upside down, no diff');
  for (const file of ['/etc/passwd', '../x.go', '', 7]) assert.strictEqual(a.changeContext({ file, diff }, '/w'), null, String(file));
  assert.strictEqual(a.changeContext(null, '/w'), null);
  const long = a.changeContext({ file: 'a.go', from: 1, to: 1, diff: '+é'.repeat(40000) }, '/w');
  assert.strictEqual(new TextEncoder().encode(long.diff).length, 64 << 10);
  assert.deepStrictEqual([a.contextLabel(a.changeContext({ file: 'a.go', from: 3, to: 6, diff }, '/w')), a.contextLabel({ file: 'a.go', from: 8, to: 8, side: 'old', diff }),
    a.contextLabel({ file: 'a.go', diff })], ['a.go · lines 3–6 · change', 'a.go · old line 8 · change', 'a.go · change']);
});

test('offers a chat the models of its agent, as the walkthrough does', () => {
  assert.strictEqual(a.modelsOf, require('../web/wtutil.js').modelsOf);
  assert.deepStrictEqual(a.modelChoices('codex', '', 'gpt-6-astra').map(c => c.label), ['Default (gpt-6-astra)']);
  assert.strictEqual(a.modelLabel('claude', 'claude-haiku-5-5'), 'Haiku 5.5');
});

test('keeps each chat\'s draft and scroll, and forgets the deleted ones', () => {
  let v = a.cleanViews({ c1: { draft: 'half a question', scroll: 120, at: 5 }, bad: 'x', c2: { scroll: -4, junk: 1, model: 'a b', at: 1 },
    'new:board': { agent: 'codex', model: 'gpt-6-astra', effort: 'max', draft: '', at: 2 } });
  assert.deepStrictEqual(v, { c1: { at: 5, draft: 'half a question', scroll: 120 }, 'new:board': { at: 2, agent: 'codex', model: 'gpt-6-astra', effort: 'max' } });
  v = a.keepView(v, 'c1', { scroll: null }, 10);
  assert.deepStrictEqual(v.c1, { draft: 'half a question', at: 10 });
  v = a.keepView(v, 'c1', { draft: '' }, 11);
  assert.ok(!('c1' in v), 'a view left empty goes');
  v = a.keepView(v, a.newKey('proj-12'), { draft: 'next', agent: 'claude' }, 12);
  assert.deepStrictEqual(v['new:proj-12'], { draft: 'next', agent: 'claude', at: 12 });
  assert.deepStrictEqual(Object.keys(a.forgetViews(v, ['new:proj-12', 'nope'])), ['new:board']);
  // beyond the cap the views written longest ago go
  let many = {};
  for (let i = 0; i < 105; i++) many = a.keepView(many, 'c' + i, { draft: 'd' + i }, i);
  assert.strictEqual(Object.keys(many).length, 100);
  assert.ok(!('c4' in many) && 'c5' in many && 'c104' in many);
  assert.deepStrictEqual(a.cleanViews(null), {});
  assert.deepStrictEqual(a.cleanViews([1]), {});
});

test('reads the chat shown in each scope, the board\'s alone before scopes', () => {
  assert.deepStrictEqual(a.openOf('abc'), { board: 'abc' });
  assert.deepStrictEqual(a.openOf(''), {});
  assert.deepStrictEqual(a.openOf({ board: 'a', 'proj-12': 'b', bad: 3, empty: '' }), { board: 'a', 'proj-12': 'b' });
  assert.deepStrictEqual(a.openOf(null), {});
  assert.deepStrictEqual(a.openOf(['a']), {});
});

test('tells whether a question was asked, which fixes the agent', () => {
  assert.strictEqual(a.asked({ messages: [{ role: 'applied' }] }), false);
  assert.strictEqual(a.asked({ messages: [{ role: 'user', text: 'q' }] }), true);
  assert.strictEqual(a.asked(null), false);
});

test('refuses a question the server would refuse before it goes, so it can be shortened', () => {
  assert.strictEqual(a.questionProblem('What needs my attention?'), '');
  assert.strictEqual(a.questionProblem('  ' + 'x'.repeat(8192) + '\n'), '', '8 KB once trimmed, as the server trims it');
  assert.strictEqual(a.questionProblem('x'.repeat(8500)), 'The question is 8.3 KB, and the agent takes at most 8 KB: shorten it');
  assert.ok(a.questionProblem('é'.repeat(4097)), 'bytes count, not characters');
  assert.strictEqual(a.questionProblem(''), '');
});

test('keeps the board and Today apart from the workspaces, each with chats of its own', () => {
  assert.deepStrictEqual(a.FIXED, ['board', 'today']);
  assert.deepStrictEqual([{ scope: 'today' }, { scope: 'board' }, {}, null, { scope: 'proj-12' }].map(a.inWorkspace), [false, false, false, false, true]);
  assert.deepStrictEqual(a.chips('today').map(c => c.label || c.ask),
    ['Brief me for today', 'Plan my day', 'What did I do yesterday?', 'Which PRs need me?', 'How is my work in progress doing?', "What's stuck?"]);
  assert.strictEqual(a.chips('today')[0].brief, true, 'the first asks for the day\'s briefing');
  P.set(OFF);
  assert.deepStrictEqual(a.chips('today').map(c => c.label || c.ask),
    ['Brief me for today', 'Plan my day', 'What did I do yesterday?', 'How is my work in progress doing?', "What's stuck?"], 'no question of the PRs without GitHub');
  P.set(ON);
  assert.strictEqual(a.chips('board')[0].ask, 'What needs my attention?');
});

test('checks the overseer\'s own actions beside Today, and refuses archive there', () => {
  const today = { scope: 'today' };
  const pr = 'https://github.com/acme/api/pull/175';
  assert.deepStrictEqual(a.checkAction({ action: 'add_task', text: '  Answer bob\non api#175 ', ticket: 'proj-1031', pr, source: 'x' }, today),
    { action: { action: 'add_task', text: 'Answer bob on api#175', ticket: 'PROJ-1031', pr } });
  assert.deepStrictEqual(a.checkAction({ action: 'add_task', text: 'x'.repeat(500) }, today).action.text.length, 500);
  assert.deepStrictEqual(a.checkAction({ action: 'open_pr', url: pr }, today), { action: { action: 'open_pr', url: pr } });
  assert.deepStrictEqual(a.checkAction({ action: 'nudge_session', key: 'nt-fix-login', text: ' Rebase onto main,\nthen run the tests. ' }, today),
    { action: { action: 'nudge_session', key: 'nt-fix-login', text: 'Rebase onto main,\nthen run the tests.' } });
  assert.strictEqual(a.checkAction({ action: 'nudge_session', key: 'AB-1', text: 'x'.repeat(16384) }, today).action.text.length, 16384);
  assert.deepStrictEqual(a.checkAction({ action: 'show_on_board', filter: 'working' }, today), { action: { action: 'show_on_board', filter: 'working' } });
  assert.deepStrictEqual(a.checkAction({ action: 'show_on_board', filter: 'turn' }, today), { action: { action: 'show_on_board', filter: 'turn' } }, 'the older name of what needs you is still taken');
  assert.deepStrictEqual(a.checkAction({ action: 'show_on_board', key: 'proj-1003' }, today), { action: { action: 'show_on_board', key: 'PROJ-1003' } });
  assert.deepStrictEqual(a.checkAction({ action: 'start_ticket', key: 'PROJ-1031', lane: 'research' }, today).action, { action: 'start_ticket', key: 'PROJ-1031', lane: 'research' });
  for (const action of ['set_status', 'refresh', 'clean_up', 'open_ticket', 'attach', 'prefill_new_session', 'start_no_ticket']) {
    assert.ok(!/^Workbench offers no action/.test(a.checkAction({ action }, today).error || ''), action + ' is the board\'s, and Today\'s too');
  }
  const bad = [
    [{ action: 'add_task' }, 'It has no "text", which it needs: one line of at most 500 characters'],
    [{ action: 'add_task', text: '   ' }, 'text "   " is not one line of at most 500 characters'],
    [{ action: 'add_task', text: 'x'.repeat(501) }],
    [{ action: 'add_task', text: 'x', ticket: 'not a key' }],
    [{ action: 'add_task', text: 'x', pr: 'https://github.com/acme/api/issues/175' }],
    [{ action: 'open_pr' }, 'It has no "url", which it needs: a pull request\'s address on GitHub, https://github.com/OWNER/REPO/pull/N'],
    [{ action: 'open_pr', url: 'https://github.com/acme/api' }],
    [{ action: 'open_pr', url: 'http://github.com/acme/api/pull/175' }],
    [{ action: 'open_pr', url: 'https://github.example.com/acme/api/pull/175' }],
    [{ action: 'open_pr', url: pr + '/files' }],
    [{ action: 'nudge_session', key: 'AB-1' }, 'It has no "text", which it needs: text of at most 16 KiB'],
    [{ action: 'nudge_session', text: 'go on' }, 'It has no "key", which it needs: a ticket\'s key: a Jira key such as PROJ-123, or a no-ticket item\'s nt-…'],
    [{ action: 'nudge_session', key: 'AB-1', text: 'x'.repeat(16385) }],
    [{ action: 'nudge_session', key: 'AB-1', text: 'é'.repeat(8193) }],
    [{ action: 'nudge_session', key: 'AB-1', text: ' \n ' }],
    [{ action: 'show_on_board' }, 'It names no ticket or filter to show'],
    [{ action: 'show_on_board', filter: 'waiting', key: 'AB-1' }, 'It shows the board at a ticket or filtered, not both'],
    [{ action: 'show_on_board', filter: 'idle' }],
    [{ action: 'archive', key: 'AB-1' }, 'Workbench offers no action "archive" in this chat'],
  ];
  for (const [raw, want] of bad) {
    const got = a.checkAction(raw, today).error;
    assert.ok(got, JSON.stringify(raw));
    if (want) assert.strictEqual(got, want);
  }
  // the board and the workspaces take none of them but the message to a ticket's session
  for (const action of ['add_task', 'open_pr', 'show_on_board']) {
    assert.match(a.checkAction({ action }).error, /^Workbench offers no action/);
    assert.match(a.checkAction({ action }, { scope: 'proj-12', root: '/w', key: '' }).error, /^Workbench offers no action/);
  }
  const message = { action: 'nudge_session', key: 'PROJ-1031', text: 'Token refresh fails: see api/token.go:42' };
  for (const ctx of [{}, { scope: 'proj-12', root: '/w', key: '' }, { scope: 'main', root: '/w/main', question: true }]) {
    assert.deepStrictEqual(a.checkAction(message, ctx), { action: message }, JSON.stringify(ctx));
  }
  assert.match(a.checkAction(message, { scope: 'task-rfc', root: '/w/task-rfc', key: '', taskSpace: true }).error, /^Workbench offers no action/);
  assert.deepStrictEqual(a.parseAnswer(block(`{"action": "open_pr", "url": "${pr}"}`), today).map(s => s.kind), ['action']);
  assert.deepStrictEqual(a.parseAnswer(block('{"action": "archive", "key": "AB-1"}'), today).map(s => s.kind), ['refused'], 'archive is refused beside Today');
});

test('words the overseer\'s actions, and what a ticket session started does in Jira', () => {
  const today = { scope: 'today' };
  const cases = [
    [{ action: 'add_task', text: 'Answer bob on api#175', ticket: 'PROJ-1031', pr: 'https://github.com/acme/api/pull/175' },
      "Add to today's list: “Answer bob on api#175”", 'Add', [['Ticket', 'PROJ-1031'], ['PR', 'api#175'], ['Does', 'Nothing changes in the ledger or Jira']]],
    [{ action: 'add_task', text: 'Approve or park PROJ-1016' }, "Add to today's list: “Approve or park PROJ-1016”", 'Add', [['Does', 'Nothing changes in the ledger or Jira']]],
    [{ action: 'open_pr', url: 'https://github.com/acme/lib/pull/236' }, 'Open lib#236 on GitHub', 'Open', [['Opens', 'https://github.com/acme/lib/pull/236']]],
    [{ action: 'nudge_session', key: 'PROJ-1003', text: 'Answer the review:\nround 1' }, "Send a message to PROJ-1003's session", 'Send',
      [['Sends', 'Answer the review:\nround 1'], ['How', 'Typed into its claude with Enter, which runs it once its turn ends; its conversation resumed on it when no claude runs it']]],
    [{ action: 'show_on_board', filter: 'turn' }, 'Show the board filtered to sessions at your turn', 'Show', [['Shows', 'Only the cards with those sessions; Esc shows them all again']]],
    [{ action: 'show_on_board', key: 'PROJ-1003' }, 'Show PROJ-1003 on the board', 'Show', [['Shows', 'Its card, clearing a filter that would hide it']]],
  ];
  for (const [action, title, apply, details] of cases) {
    assert.strictEqual(a.actionTitle(action, today), title);
    assert.strictEqual(a.applyLabel(action), apply);
    assert.deepStrictEqual(a.actionDetails(action, today), details, title);
  }
  assert.strictEqual(a.actionTitle({ action: 'show_on_board', filter: 'working' }), 'Show the board filtered to working sessions');
  assert.strictEqual(a.actionTitle({ action: 'show_on_board', filter: 'waiting' }), 'Show the board filtered to sessions waiting for you');
  assert.deepStrictEqual(['open_pr', 'show_on_board', 'add_task', 'nudge_session'].map(x => a.isView({ action: x })), [true, true, false, false]);
  const start = { action: 'start_ticket', key: 'PROJ-1031', model: 'opus' };
  const runs = ['Runs', '/ticket:ticket PROJ-1031 in a new tmux session, PROJ-1031-<n>'];
  assert.deepStrictEqual(a.actionDetails(start, today), [runs, ['Jira', 'stays as it is'], ['Model', 'opus']], 'started beside Today, Jira stays');
  const merged = { action: 'set_status', key: 'PROJ-1031', status: 'merged' }, setMerged = ['Runs', 'tix set PROJ-1031 status merged'];
  assert.deepStrictEqual(a.actionDetails(merged, today), [setMerged, ['Jira', 'the next refresh moves PROJ-1031 to Ready to Ship']],
    'moved to Ready to Ship beside Today, Jira follows on the next refresh');
  assert.deepStrictEqual(a.actionDetails(merged, { scope: 'board' }),
    [setMerged, ['Jira', 'first moves PROJ-1031 to Ready to Ship; if Jira cannot, you are asked before the card moves']]);
  const review = { action: 'set_status', key: 'PROJ-1031', status: 'in-review' }, setReview = ['Runs', 'tix set PROJ-1031 status in-review'];
  assert.deepStrictEqual(a.actionDetails(review, { scope: 'board' }),
    [setReview, ['Jira', 'first moves PROJ-1031 to In Review; if Jira cannot, you are asked before the card moves']]);
  assert.deepStrictEqual(a.actionDetails(review, today), [setReview, ['Jira', 'stays as it is']], 'moved to In Review beside Today, Jira stays');
  assert.deepStrictEqual(a.actionDetails({ ...merged, status: 'parked' }, today), [['Runs', 'tix set PROJ-1031 status parked']], 'no other move touches Jira');
  assert.deepStrictEqual(a.actionDetails(start, { scope: 'board', jiraMove: true }), [runs, ['Jira', 'also moves PROJ-1031 from To Do to In Progress'], ['Model', 'opus']]);
  assert.deepStrictEqual(a.actionDetails(start, { scope: 'board' }), [runs, ['Model', 'opus']], 'a ticket on the board, or an issue past To Do');
  assert.deepStrictEqual(a.actionDetails(start), [runs, ['Model', 'opus']]);
  assert.deepStrictEqual([a.prName('https://github.com/acme/api/pull/175'), a.prName('https://ghe.example.com/a/b/pull/9'), a.prName('nope')], ['api#175', 'b#9', 'nope']);
});

test('checks a task space\'s actions: its files, today\'s list and its task checked off', () => {
  const space = { scope: 'task-rfc', root: '/w/task-rfc', key: '', taskSpace: true };
  assert.deepStrictEqual(a.checkAction({ action: 'task_done', id: ' t1a2b3c4d ' }, space), { action: { action: 'task_done', id: 't1a2b3c4d' } });
  assert.deepStrictEqual(a.checkAction({ action: 'add_task', text: 'Ask legal about the RFC', ticket: 'proj-1003' }, space),
    { action: { action: 'add_task', text: 'Ask legal about the RFC', ticket: 'PROJ-1003' } });
  assert.deepStrictEqual(a.checkAction({ action: 'open_file', path: '/w/task-rfc/notes/findings.md', line: 3 }, space),
    { action: { action: 'open_file', path: 'notes/findings.md', line: 3 } });
  const bad = [
    [{ action: 'task_done' }, 'It has no "id", which it needs: a task\'s id from TASK.md\'s footer, such as t3f9a01cb'],
    [{ action: 'task_done', id: 'T1A2B3C4D' }], [{ action: 'task_done', id: 't1a2b3c4' }], [{ action: 'task_done', id: 7 }],
    [{ action: 'open_file', path: '../PROJ-12/a.go' }],
    [{ action: 'open_review', path: 'notes/findings.md' }, 'Workbench offers no action "open_review" in this chat'],
    [{ action: 'set_status', key: 'PROJ-1003', status: 'parked' }, 'Workbench offers no action "set_status" in this chat'],
    [{ action: 'refresh' }, 'Workbench offers no action "refresh" in this chat'],
  ];
  for (const [raw, want] of bad) {
    const got = a.checkAction(raw, space).error;
    assert.ok(got, JSON.stringify(raw));
    if (want) assert.strictEqual(got, want);
  }
  // another workspace, the board and Today take no task_done
  for (const ctx of [{ ...space, taskSpace: false }, { scope: 'board' }, { scope: 'today' }]) {
    assert.match(a.checkAction({ action: 'task_done', id: 't1a2b3c4d' }, ctx).error, /^Workbench offers no action/, JSON.stringify(ctx));
  }
  const done = { action: 'task_done', id: 't1a2b3c4d' };
  assert.strictEqual(a.actionTitle(done, space), "Check this task off today's list");
  assert.strictEqual(a.applyLabel(done), 'Check Off');
  assert.deepStrictEqual(a.actionDetails(done, space), [['Task', 't1a2b3c4d'], ['Does', 'Nothing changes in the ledger or Jira']], 'nothing names it: its id');
  const named = { ...space, taskName: id => ({ t1a2b3c4d: 'Get the RFC doc for invoice export scoping' })[id] || '' };
  assert.deepStrictEqual(a.actionDetails(done, named)[0], ['Task', 'Get the RFC doc for invoice export scoping'], 'the task by its text');
  assert.deepStrictEqual(a.actionDetails({ ...done, id: 't9e9e9e9e' }, named)[0], ['Task', 't9e9e9e9e'], 'an id nothing names stays an id');
  assert.strictEqual(a.isView(done), false);
  assert.deepStrictEqual(a.parseAnswer(block('{"action": "task_done", "id": "t1a2b3c4d"}'), space).map(s => s.kind), ['action']);
});

test('words what an answer cost and how long it took', () => {
  assert.strictEqual(a.costLine({ costUSD: 0.14, durationMs: 31000, turns: 3 }), '$0.14 · took 31s');
  assert.strictEqual(a.costLine({ costUSD: 1.2, durationMs: 125400 }), '$1.20 · took 2m');
  assert.strictEqual(a.costLine({ costUSD: 0.004, durationMs: 400 }), '<$0.01 · took <1s');
  assert.strictEqual(a.costLine({ durationMs: 120000 }), 'took 2m', 'Codex reports no cost');
  assert.strictEqual(a.costLine({ costUSD: 0.29 }), '$0.29');
  assert.strictEqual(a.costLine({ costUSD: 0, durationMs: 0 }), '');
  assert.strictEqual(a.costLine({ role: 'assistant', text: 'hi' }), '');
  assert.strictEqual(a.costLine(null), '');
  assert.deepStrictEqual([null, {}, { running: true }, { running: true, asking: { text: 'q' } }].map(a.chatState), ['', '', 'answering', 'asking you']);
  assert.deepStrictEqual(a.captureItems({ artifacts: [{ name: 'a.png', kind: 'image', url: '/f?a', modified: '2026-01-01' }, { name: 'b.mp4', kind: 'video', url: '/f?b' }, { name: 'c.png', kind: 'image', url: '/f?c', modified: '2026-01-02' }, { name: 'd.png', kind: 'image' }] }),
    [{ name: 'c.png', url: '/f?c' }, { name: 'a.png', url: '/f?a' }]);
  assert.deepStrictEqual([a.captureItems(null), a.captureItems({ artifacts: [{ name: 'a.png', kind: 'image', url: '/f' }, { name: 'b.png', kind: 'image', url: '/g' }] }, 1).length], [[], 1]);
  assert.deepStrictEqual(['api/export.go:12-14', 'api/export.go:1', 'README.md'].map(a.refPath), ['api/export.go', 'api/export.go', 'README.md']);
  assert.strictEqual(a.costLine({ costUSD: 'lots', durationMs: -5 }), '');
});

test('cuts the Today page a question takes along at what the server takes', () => {
  assert.strictEqual(a.TODAY_MAX, 16 << 10);
  assert.strictEqual(a.cutBytes('héllo', 3), 'hé');
  assert.strictEqual(a.cutBytes('hello', 16), 'hello');
});

test('offers a walkthrough of the answers of a question that came whole', () => {
  const q = { kind: 'question' };
  assert.strictEqual(a.walkable(q, { role: 'assistant', text: 'The worker answers in [handleToken](worker/api/token.go:6-12).' }), true);
  assert.strictEqual(a.walkable(q, { role: 'assistant', text: 'half', error: 'stopped' }), false);
  assert.strictEqual(a.walkable(q, { role: 'assistant', text: ' ' }), false);
  assert.strictEqual(a.walkable(q, { role: 'user', text: 'How?' }), false);
  assert.strictEqual(a.walkable({ kind: '' }, { role: 'assistant', text: 'x' }), false, 'another chat of the workspace');
  assert.strictEqual(a.walkable(null, { role: 'assistant', text: 'x' }), false);
});

test('names an answer\'s walkthrough by the question it answers, else by the chat', () => {
  const c = { title: 'Token renewal', messages: [
    { id: 'q1', role: 'user', text: 'How does the api renew its token?\nIn detail.' }, { id: 'a1', role: 'assistant', text: 'On a ticker.' },
    { id: 'q2', role: 'user', text: 'And when the worker answers 502?' }, { id: 'x', role: 'applied', text: 'opened' }, { id: 'a2', role: 'assistant', text: 'It retries.' },
    { id: 'q3', role: 'user', text: '' }, { id: 'a3', role: 'assistant', text: 'The screenshot shows a 401.' },
  ] };
  assert.strictEqual(a.answerTopic(c, 'a1'), 'How does the api renew its token?');
  assert.strictEqual(a.answerTopic(c, 'a2'), 'And when the worker answers 502?', 'a follow-up');
  assert.strictEqual(a.answerTopic(c, 'a3'), 'Token renewal', 'a question of images alone');
  assert.strictEqual(a.answerTopic(c, 'gone'), 'Token renewal');
  assert.strictEqual(a.answerTopic(null, 'a1'), 'New chat');
});

test('a question proposes opening a file, a message to a session and the writes, nothing of the board\'s or a workspace\'s own', () => {
  const ctx = { scope: 'main', root: '/w/main', question: true };
  const segs = a.parseAnswer('Open it:\n' + block('{"action": "open_file", "path": "api/main.go"}'), ctx);
  assert.deepStrictEqual(segs.map(s => s.kind), ['md', 'action']);
  assert.deepStrictEqual(a.checkAction({ action: 'open_file', path: 'api/main.go' }, ctx), { action: { action: 'open_file', path: 'api/main.go' } });
  for (const action of ['open_review', 'set_status', 'attach', 'refresh', 'start_ticket', 'add_task', 'task_done']) {
    assert.match(a.checkAction({ action }, ctx).error, /^Workbench offers no action/, action);
  }
});

test('says how a message to a ticket\'s session went', () => {
  const r = (status, json) => ({ ok: status === 200, status, json, text: '' });
  const cases = [
    [r(200, { ok: true, name: 'PROJ-1-1', mode: 'typed', working: false }), { ok: true, text: 'Sent to PROJ-1-1' }],
    [r(200, { ok: true, name: 'PROJ-1-1', mode: 'typed', working: true }), { ok: true, text: 'Sent to PROJ-1-1, which runs it once its turn ends' }],
    [r(200, { ok: true, name: 'PROJ-1-2', mode: 'resumed', working: false }), { ok: true, text: "Resumed PROJ-1's conversation in PROJ-1-2 on the message" }],
    [r(409, { error: 'waiting', detail: 'permission prompt', name: 'PROJ-1-1' }), { ok: false, text: 'PROJ-1-1 waits for an answer (permission prompt): answer it, then try again' }],
    [r(409, { error: 'busy', detail: 'claude in PROJ-1-1 has not registered yet', name: 'PROJ-1-1' }), { ok: false, text: 'Claude in PROJ-1-1 has not registered yet' }],
    [r(409, { error: 'external', detail: "claude (pid 12) runs PROJ-1 outside Workbench's terminals, in ~/w" }),
      { ok: false, text: "Claude (pid 12) runs PROJ-1 outside Workbench's terminals, in ~/w: paste the message there yourself" }],
    [r(409, { error: 'no-session', detail: 'no conversation of PROJ-1 to resume' }), { ok: false, text: 'PROJ-1 has no Claude session or conversation to send it to' }],
    [r(409, { error: 'submitting', detail: 'a submit of PROJ-1 is running' }), { ok: false, text: 'A submit of PROJ-1 is running: try again in a moment' }],
    [r(409, { error: 'not-entered', name: 'PROJ-1-1' }), { ok: true, text: 'Typed into PROJ-1-1, but its Enter failed: press Enter in its terminal' }],
    [r(404, null), { ok: false, text: 'PROJ-1 is not in the ledger: nothing was sent' }],
    [{ ok: false, status: 0, json: null, text: 'Failed to fetch' }, { ok: false, text: 'Not sent: Failed to fetch' }],
  ];
  for (const [res, want] of cases) assert.deepStrictEqual(a.sentOutcome('PROJ-1', res), want, JSON.stringify(res.json));
});

// ---- writes to Jira and GitHub, which the board's, Today's and a workspace's agents propose

const WRITES = ['jira_create', 'jira_update', 'jira_transition', 'jira_comment', 'jira_link',
  'gh_pr_comment', 'gh_pr_ready', 'gh_pr_reviewers', 'gh_pr_edit', 'gh_run_rerun', 'gh_pr_review'];
const PR175 = 'https://github.com/acme/api/pull/175', PR188 = 'https://github.com/acme/api/pull/188';
// PRS are the pull requests GET /api/github/target reads, by OWNER/REPO#N; targetOf answers it as the
// page keeps it: the repos Workbench knows, and their pull requests.
const PRS = {
  'acme/api#188': { author: 'alice', title: 'Retry on 502', state: 'OPEN', draft: false, viewerDidAuthor: false },
  'acme/api#175': { author: 'bob', title: 'Renew the token', state: 'OPEN', draft: true, viewerDidAuthor: false },
  'acme/web#255': { author: 'me', title: 'Widget report export link', state: 'OPEN', draft: true, viewerDidAuthor: true },
  'acme/api#189': { author: 'alice', title: 'Ready one', state: 'OPEN', draft: false, viewerDidAuthor: false },
  'acme/api#99': { author: 'alice', title: 'Old', state: 'MERGED', draft: false, viewerDidAuthor: false },
};
const targetOf = (repo, number) => (repo === 'acme/website' ? { repo, known: false } : { repo, known: true, ...(number && PRS[`${repo}#${number}`] ? { pr: PRS[`${repo}#${number}`] } : {}) });
// NAMES are what GET /api/jira/names reads; namesOf answers a card's query as the page keeps it.
const NAMES = { accounts: { '0123456789abcdef01234567': 'Alice Example' }, teams: { default: 'Widgets team', '0b5c2d1e-1111-2222-3333-444455556666': 'Platform' },
  fields: { customfield_12345: { name: 'Story points' }, customfield_10050: { name: 'Component', values: { 10001: 'Backend' } } } };
const namesOf = () => NAMES;

test('checks and normalizes the Jira actions, beside the board and beside Today', () => {
  const create = { action: 'jira_create', project: 'proj', type: ' Task ', summary: '  Export the widget\treport as CSV ', description: '## Goal\n\nExport it. ', parent: 'proj-1036',
    assignee: 'me', priority: 'High', labels: ['ui', 'csv', 'ui'], team: 'default', fields: { customfield_12345: 42, customfield_10021: { value: 'Backend' } }, extra: 'ignored' };
  const created = { action: 'jira_create', project: 'PROJ', type: 'Task', summary: 'Export the widget report as CSV', description: '## Goal\n\nExport it.', parent: 'PROJ-1036',
    assignee: 'me', priority: 'High', labels: ['ui', 'csv'], team: 'default', fields: { customfield_12345: 42, customfield_10021: { value: 'Backend' } } };
  for (const ctx of [{}, { scope: 'board' }, { scope: 'today' }]) assert.deepStrictEqual(a.checkAction(create, ctx), { action: created }, JSON.stringify(ctx));
  const deep = { customfield_10030: [{ a: { b: [null, 'x'.repeat(1900)] } }], customfield_123456789012: true };
  assert.deepStrictEqual(a.checkAction({ action: 'jira_create', project: 'PROJ', type: "Won't Do 2.0", summary: 's', fields: deep, priority: 3 }).action,
    { action: 'jira_create', project: 'PROJ', type: "Won't Do 2.0", summary: 's', priority: '3', fields: deep }, 'four levels and 2 KiB of JSON a value; a name with an apostrophe; an ID');
  assert.deepStrictEqual(a.checkAction({ action: 'jira_create', project: 'OPS', type: 'Bug', summary: 'x'.repeat(255), labels: [], fields: {}, parent: null }).action,
    { action: 'jira_create', project: 'OPS', type: 'Bug', summary: 'x'.repeat(255) }, 'empty lists and nulls count as absent');
  assert.deepStrictEqual(a.checkAction({ action: 'jira_create', project: 'PROJ', type: 'Task', summary: 'One label', labels: 'ui', assignee: '123456:00000000-0000-0000-0000-000000000000' }).action,
    { action: 'jira_create', project: 'PROJ', type: 'Task', summary: 'One label', labels: ['ui'], assignee: '123456:00000000-0000-0000-0000-000000000000' });
  assert.deepStrictEqual(a.checkAction({ action: 'jira_create', project: 'PROJ', type: 'Task', summary: '-o json output is ignored' }).action.summary, '-o json output is ignored',
    'a summary may start with a hyphen: twg takes it with its option, --summary=…');
  const team = '0b5c2d1e-1111-2222-3333-444455556666';
  assert.deepStrictEqual(a.checkAction({ action: 'jira_update', key: 'proj-1040', summary: 'New  title', description: 'Body', assignee: 'none', priority: 'High', add_labels: 'ui',
    remove_labels: ['wip'], parent: 'none', team: 'none', due: '2026-11-03', sprint: 'none', story_points: '3' }).action,
  { action: 'jira_update', key: 'PROJ-1040', summary: 'New title', description: 'Body', assignee: 'none', priority: 'High', add_labels: ['ui'], remove_labels: ['wip'], parent: 'none',
    team: 'none', due: '2026-11-03', sprint: 'none', story_points: 3 });
  assert.deepStrictEqual(a.checkAction({ action: 'jira_update', key: 'PROJ-1040', parent: 'proj-1', team, sprint: 42, due: 'none', story_points: 0.5 }).action,
    { action: 'jira_update', key: 'PROJ-1040', parent: 'PROJ-1', team, sprint: '42', due: 'none', story_points: 0.5 });
  assert.strictEqual(a.checkAction({ action: 'jira_update', key: 'PROJ-1040', team: 'ari:cloud:identity::team/' + team }).action.team, 'ari:cloud:identity::team/' + team);
  assert.deepStrictEqual(a.checkAction({ action: 'jira_transition', key: 'proj-1040', to: ' In Review ', comment: 'PRs are up. ' }, { scope: 'today' }).action,
    { action: 'jira_transition', key: 'PROJ-1040', to: 'In Review', comment: 'PRs are up.' });
  assert.deepStrictEqual(a.checkAction({ action: 'jira_comment', key: 'proj-1040', body: ' Looks *good*.\n' }).action, { action: 'jira_comment', key: 'PROJ-1040', body: 'Looks *good*.' });
  assert.deepStrictEqual(a.checkAction({ action: 'jira_link', key: 'proj-1040', target: 'proj-1041', type: 'Blocks' }).action,
    { action: 'jira_link', key: 'PROJ-1040', target: 'PROJ-1041', type: 'Blocks' });
  assert.strictEqual(a.checkAction({ action: 'jira_comment', key: 'PROJ-1', body: 'é'.repeat(16384) }).action.body.length, 16384, '32 KiB of a comment, in bytes');
});

test('refuses a Jira action that lacks or botches a field, or changes nothing, saying why in the user\'s words', () => {
  const c = { action: 'jira_create', project: 'PROJ', type: 'Task', summary: 'x' };
  const bad = [
    [{ ...c, project: undefined }, 'It has no "project", which it needs: a Jira project\'s key, such as PROJ'],
    [{ ...c, type: '' }, 'It has no "type", which it needs: a name of letters, digits, spaces, dots, dashes and apostrophes'],
    [{ ...c, summary: undefined }, 'It has no "summary", which it needs: one line of at most 255 characters'],
    [{ ...c, project: 'proj-1' }, 'project "proj-1" is not a Jira project\'s key, such as PROJ'], [{ ...c, project: 'S' }], [{ ...c, project: '-X' }], [{ ...c, project: 'SA ASY' }],
    [{ ...c, project: 7 }], [{ ...c, project: 'P'.repeat(33) }],
    [{ ...c, type: 'x'.repeat(101) }], [{ ...c, type: 'Task\nBug' }], [{ ...c, type: '--yes' }], [{ ...c, type: 'Task; rm' }], [{ ...c, type: 'Sub/task' }],
    [{ ...c, summary: 'x'.repeat(256) }, `summary "${'x'.repeat(78)}… is not one line of at most 255 characters`], [{ ...c, summary: '   ' }], [{ ...c, summary: ['x'] }],
    [{ ...c, summary: 'bell\u0007' }],
    [{ ...c, description: 'x'.repeat((32 << 10) + 1) }], [{ ...c, description: '  \n ' }, 'description "  \\n " is not text, not blank, of at most 32 KiB'], [{ ...c, description: 5 }],
    [{ ...c, parent: 'nt-fix-login' }], [{ ...c, parent: 'not a key' }], [{ ...c, parent: 'none' }, 'parent "none" is not a Jira key such as PROJ-123'],
    [{ ...c, assignee: 'someone else' }, 'assignee "someone else" is not me, none or a Jira account ID a read gave'], [{ ...c, assignee: '-me' }], [{ ...c, assignee: 'x'.repeat(65) }],
    [{ ...c, assignee: 'a:b:c' }], [{ ...c, assignee: 'a_b' }],
    [{ ...c, priority: 'Hi\ngh' }], [{ ...c, priority: '--help' }],
    [{ ...c, labels: ['needs review'] }, 'Jira labels can\'t hold spaces: "needs review"'], [{ ...c, labels: ['a,b'] }, 'Jira labels can\'t hold commas: "a,b"'],
    [{ ...c, labels: [''] }, 'Jira labels can\'t be empty: ""'], [{ ...c, labels: [7] }, 'Jira labels are text: [7]'], [{ ...c, labels: 'has space' }, 'Jira labels can\'t hold spaces: "has space"'],
    [{ ...c, labels: ['-ppersonal'] }, 'Jira labels can\'t start with a hyphen: "-ppersonal"'],
    [{ ...c, labels: Array.from({ length: 21 }, (_, i) => 'l' + i) }, '21 Jira labels at once: at most 20'], [{ ...c, labels: ['x'.repeat(256)] }, `Jira labels can't be longer than 255 characters: "${'x'.repeat(78)}…`],
    [{ ...c, labels: ['a\u0007b'] }, 'Jira labels can\'t hold control characters: "a\\u0007b"'], [{ ...c, labels: ['a\u0085b'] }], [{ ...c, labels: ['a\u009bb'] }],
    [{ ...c, team: 'my team' }, 'team "my team" is not default (jira_team\'s team) or a team\'s ID'], [{ ...c, team: 'none' }], [{ ...c, team: '0b5c2d1e' }],
    [{ ...c, team: 'default', fields: { customfield_10100: '0b5c2d1e-1111-2222-3333-444455556666' } }, 'It sets the team twice, by team and by the Team field, customfield_10100: name it once'],
    [{ ...c, fields: 'x' }], [{ ...c, fields: { summary: 'x' } }, 'fields {"summary":"x"} is not custom fields by the IDs create-metadata gives, customfield_<number>, at most 20, each value JSON of at most 2 KiB'],
    [{ ...c, fields: { customfield_x: 1 } }],
    [{ ...c, fields: { customfield_1: 'x'.repeat(2047) } }], [{ ...c, fields: { customfield_1: { a: { b: { c: { d: { e: 1 } } } } } } }], [{ ...c, fields: { customfield_1: null } }],
    [{ ...c, fields: { customfield_1234567890123: 1 } }],
    [{ ...c, fields: Object.fromEntries(Array.from({ length: 21 }, (_, i) => ['customfield_' + i, i])) }],
    [{ action: 'jira_update', key: 'PROJ-1040' }, 'The update changes nothing: it names no field to change'],
    [{ action: 'jira_update', key: 'nt-fix-login', priority: 'High' }, 'key "nt-fix-login" is not a Jira key such as PROJ-123'],
    [{ action: 'jira_update', priority: 'High' }, 'It has no "key", which it needs: a Jira key such as PROJ-123'],
    [{ action: 'jira_update', key: 'PROJ-1040', due: '2026-13-01' }, 'due "2026-13-01" is not a date, YYYY-MM-DD, or none'], [{ action: 'jira_update', key: 'PROJ-1040', due: '2026-02-30' }],
    [{ action: 'jira_update', key: 'PROJ-1040', due: '11/03/2026' }],
    [{ action: 'jira_update', key: 'PROJ-1040', story_points: -1 }, 'story_points -1 is not a number of story points from 0 to 1000'], [{ action: 'jira_update', key: 'PROJ-1040', story_points: 'many' }],
    [{ action: 'jira_update', key: 'PROJ-1040', story_points: 1001 }],
    [{ action: 'jira_update', key: 'PROJ-1040', sprint: '-1' }, 'sprint "-1" is not one line of at most 100 characters, not starting with a hyphen'],
    [{ action: 'jira_update', key: 'PROJ-1040', sprint: 'x'.repeat(101) }],
    [{ action: 'jira_update', key: 'PROJ-1040', add_labels: ['ui'], remove_labels: ['ui'] }, 'It adds and removes the label ui'],
    [{ action: 'jira_update', key: 'PROJ-1040', parent: 'proj-1040' }, "PROJ-1040 can't be its own parent"],
    [{ action: 'jira_comment', key: 'PROJ-1040', body: 'a\u0000b' }],
    [{ action: 'jira_transition', key: 'PROJ-1040' }, 'It has no "to", which it needs: one line of at most 100 characters, not starting with a hyphen'],
    [{ action: 'jira_transition', key: 'PROJ-1040', to: 'x'.repeat(101) }], [{ action: 'jira_transition', key: 'PROJ-1040', to: 'Done', comment: 'x'.repeat((32 << 10) + 1) }],
    [{ action: 'jira_comment', key: 'PROJ-1040' }, 'It has no "body", which it needs: text, not blank, of at most 32 KiB'],
    [{ action: 'jira_comment', key: 'PROJ-1040', body: '  ' }, 'body "  " is not text, not blank, of at most 32 KiB'],
    [{ action: 'jira_link', key: 'PROJ-1040', target: 'proj-1040', type: 'Blocks' }, "PROJ-1040 can't be linked to itself"],
    [{ action: 'jira_link', key: 'PROJ-1040', target: 'PROJ-1041' }, 'It has no "type", which it needs: a name of letters, digits, spaces, dots, dashes and apostrophes'],
    [{ action: 'jira_link', key: 'PROJ-1040', target: 'PROJ-1041', type: 'Blocks; rm' }],
  ];
  for (const [raw, want] of bad) {
    const got = a.checkAction(raw).error;
    assert.ok(got, JSON.stringify(raw));
    if (want) assert.strictEqual(got, want);
  }
});

test('checks and normalizes the GitHub actions, and refuses what botches them, saying why', () => {
  const pr = { repo: 'acme/api', number: 175 };
  assert.deepStrictEqual(a.checkAction({ action: 'gh_pr_comment', repo: ' acme/api ', number: '175', body: ' LGTM \n' }, { scope: 'today' }).action,
    { action: 'gh_pr_comment', ...pr, body: 'LGTM' });
  assert.deepStrictEqual(a.checkAction({ action: 'gh_pr_ready', repo: 'acme/web', number: 255 }).action, { action: 'gh_pr_ready', repo: 'acme/web', number: 255 });
  assert.deepStrictEqual(a.checkAction({ action: 'gh_pr_reviewers', ...pr, add: ['alice', '@bob', 'Alice', 'acme/backend', 'acme/web.ui', 'old--login-'], remove: 'old-reviewer' }).action,
    { action: 'gh_pr_reviewers', ...pr, add: ['alice', 'bob', 'acme/backend', 'acme/web.ui', 'old--login-'], remove: ['old-reviewer'] }, 'logins as Workbench takes them, legacy ones too');
  assert.deepStrictEqual(a.checkAction({ action: 'gh_pr_edit', ...pr, title: '  Fix token\nrenewal ', body: 'New body', add_labels: ['bug', 'good first issue'], remove_labels: 'wip' }).action,
    { action: 'gh_pr_edit', ...pr, title: 'Fix token renewal', body: 'New body', add_labels: ['bug', 'good first issue'], remove_labels: ['wip'] });
  assert.deepStrictEqual(a.checkAction({ action: 'gh_run_rerun', repo: 'acme/api', run: '18234567890' }).action, { action: 'gh_run_rerun', repo: 'acme/api', run: 18234567890 });
  assert.strictEqual(a.checkAction({ action: 'gh_pr_ready', repo: 'acme/api', number: 2 ** 31 - 1 }).action.number, 2 ** 31 - 1);
  assert.deepStrictEqual(a.checkAction({ action: 'gh_pr_review', repo: 'acme/api', number: 188, event: 'APPROVE' }).action,
    { action: 'gh_pr_review', repo: 'acme/api', number: 188, event: 'approve' });
  assert.deepStrictEqual(a.checkAction({ action: 'gh_pr_review', ...pr, event: 'request-changes', body: 'Split it.' }).action, { action: 'gh_pr_review', ...pr, event: 'request_changes', body: 'Split it.' });
  assert.strictEqual(a.checkAction({ action: 'gh_pr_comment', ...pr, body: 'x'.repeat(64 << 10) }).action.body.length, 64 << 10);
  const bad = [
    [{ action: 'gh_pr_comment', number: 175, body: 'x' }, 'It has no "repo", which it needs: a GitHub repository, OWNER/REPO'],
    [{ action: 'gh_pr_comment', repo: 'acme/api', body: 'x' }, 'It has no "number", which it needs: a pull request\'s number'],
    [{ action: 'gh_pr_comment', ...pr }, 'It has no "body", which it needs: text, not blank, of at most 64 KiB'], [{ action: 'gh_pr_comment', ...pr, body: ' \n ' }],
    [{ action: 'gh_pr_comment', ...pr, body: 'x'.repeat((64 << 10) + 1) }], [{ action: 'gh_pr_comment', ...pr, body: 'é'.repeat((32 << 10) + 1) }],
    ...['api', 'acme/api/extra', '../api', 'acme/..', 'acme/.', 'acme co/api', 'https://github.com/acme/api', '-x/api', 'a'.repeat(40) + '/api', 'acme/' + 'e'.repeat(101), 7]
      .map(repo => [{ action: 'gh_pr_ready', repo, number: 1 }]),
    [{ action: 'gh_pr_ready', repo: 'api', number: 1 }, 'repo "api" is not a GitHub repository, OWNER/REPO'],
    ...[0, -1, 1.5, '12a', 'x', '', 2 ** 31, 2 ** 53].map(number => [{ action: 'gh_pr_ready', repo: 'acme/api', number }]),
    [{ action: 'gh_pr_ready', repo: 'acme/api', number: 0 }, 'number 0 is not a pull request\'s number'],
    [{ action: 'gh_pr_reviewers', ...pr }, 'It names no reviewer to ask or to stop asking'],
    ...['bad login!', '-alice', 'alice ada', 'alice,ada', 'a'.repeat(40), 'acme/', '/team', 'a/b/c', 'acme/-team'].map(login => [{ action: 'gh_pr_reviewers', ...pr, add: [login] }]),
    [{ action: 'gh_pr_reviewers', ...pr, add: ['alice ada'] }, 'add ["alice ada"] is not GitHub logins or teams, ORG/SLUG, at most 10'],
    [{ action: 'gh_pr_reviewers', ...pr, add: ['alice'], remove: ['ALICE'] }, 'It asks ALICE for a review and stops asking them'],
    [{ action: 'gh_pr_reviewers', ...pr, add: Array.from({ length: 11 }, (_, i) => 'r' + i) }],
    [{ action: 'gh_pr_edit', ...pr, remove_labels: Array.from({ length: 11 }, (_, i) => 'l' + i) }, '11 GitHub labels at once: at most 10'],
    [{ action: 'gh_pr_edit', ...pr }, 'The edit changes nothing: it names no title, description or label'], [{ action: 'gh_pr_edit', ...pr, title: 'x'.repeat(257) }],
    [{ action: 'gh_pr_edit', ...pr, title: '  ' }],
    [{ action: 'gh_pr_edit', ...pr, add_labels: ['a,b'] }, 'GitHub labels can\'t hold commas: "a,b"'], [{ action: 'gh_pr_edit', ...pr, add_labels: ['x'.repeat(51)] }],
    [{ action: 'gh_pr_edit', ...pr, add_labels: ['a\tb'] }], [{ action: 'gh_pr_edit', ...pr, add_labels: ['say "hi"'] }, 'GitHub labels can\'t hold quotes: "say \\"hi\\""'],
    [{ action: 'gh_pr_edit', ...pr, add_labels: ['a\u0085b'] }], [{ action: 'gh_pr_edit', ...pr, add_labels: ['-wip'] }, 'GitHub labels can\'t start with a hyphen: "-wip"'],
    [{ action: 'gh_pr_edit', ...pr, add_labels: ['bug'], remove_labels: ['bug'] }, 'It adds and removes the label bug'],
    [{ action: 'gh_run_rerun', repo: 'acme/api', run: 0 }], [{ action: 'gh_run_rerun', repo: 'acme/api', run: 'abc' }],
    [{ action: 'gh_run_rerun', repo: 'acme/api' }, 'It has no "run", which it needs: a workflow run\'s ID, as gh run list gives it'],
    [{ action: 'gh_pr_review', ...pr, event: 'merge' }, 'event "merge" is not approve, request_changes or comment'],
    [{ action: 'gh_pr_review', ...pr }, 'It has no "event", which it needs: approve, request_changes or comment'],
    [{ action: 'gh_pr_review', ...pr, event: 'request_changes' }, 'A review that requests changes needs a comment saying what to change'],
    [{ action: 'gh_pr_review', ...pr, event: 'comment', body: ' ' }],
    [{ action: 'gh_pr_review', ...pr, event: 'comment' }, 'A review comment needs its text'],
  ];
  for (const [raw, want] of bad) {
    const got = a.checkAction(raw).error;
    assert.ok(got, JSON.stringify(raw));
    if (want) assert.strictEqual(got, want);
  }
});

test('offers the writes beside the board, Today, a workspace and a question alike: never in a task space', () => {
  const someOf = { jira_create: { project: 'PROJ', type: 'Task', summary: 'x' }, jira_update: { key: 'PROJ-1', priority: 'High' }, jira_transition: { key: 'PROJ-1', to: 'Done' },
    jira_comment: { key: 'PROJ-1', body: 'x' }, jira_link: { key: 'PROJ-1', target: 'PROJ-2', type: 'Relates' }, gh_pr_comment: { repo: 'o/r', number: 1, body: 'x' },
    gh_pr_ready: { repo: 'o/r', number: 1 }, gh_pr_reviewers: { repo: 'o/r', number: 1, add: ['alice'] }, gh_pr_edit: { repo: 'o/r', number: 1, title: 't' },
    gh_run_rerun: { repo: 'o/r', run: 1 }, gh_pr_review: { repo: 'o/r', number: 1, event: 'approve' } };
  assert.deepStrictEqual(Object.keys(someOf), WRITES);
  for (const name of WRITES) {
    const raw = { action: name, ...someOf[name] };
    for (const ctx of [{}, { scope: 'board' }, { scope: 'today' }, { scope: 'proj-12', root: '/w/PROJ-12', key: 'PROJ-12' }, { scope: 'web', root: '/src/web', key: '' },
      { scope: 'proj-12', root: '/w/PROJ-12', key: 'PROJ-12', question: true }]) {
      assert.deepStrictEqual(a.checkAction(raw, ctx).action, a.checkAction(raw).action, `${name} beside ${ctx.scope || 'the board'}`);
    }
    for (const ctx of [{ scope: 'task-rfc', root: '/w/task-rfc', key: '', taskSpace: true }]) {
      assert.strictEqual(a.checkAction(raw, ctx).error, `Workbench offers no action "${name}" in this chat`, `${name} in ${JSON.stringify(ctx)}`);
    }
    assert.strictEqual(a.isWrite({ action: name }), true);
    assert.strictEqual(a.isView({ action: name }), false);
  }
  for (const name of ['set_status', 'open_pr', 'add_task', 'archive']) assert.strictEqual(a.isWrite({ action: name }), false);
  assert.deepStrictEqual(a.parseAnswer(block('{"action": "jira_comment", "key": "PROJ-1040", "body": "Done."}'), { scope: 'board' }).map(s => s.kind), ['action']);
  assert.deepStrictEqual(a.parseAnswer(block('{"action": "jira_delete", "key": "PROJ-1040"}'), { scope: 'board' }).map(s => [s.kind, s.error]),
    [['refused', 'Workbench offers no action "jira_delete" in this chat']], 'no delete');
  assert.deepStrictEqual(a.parseAnswer(block('{"action": "gh_pr_merge", "repo": "o/r", "number": 1}'), { scope: 'today' }).map(s => s.kind), ['refused'], 'no merge');
});

test('words each write for its card: what it does, its button and its rows, people, teams and fields by their names', () => {
  const ctx = { scope: 'board', jiraTeam: true, targetOf, namesOf };
  const alice = '0123456789abcdef01234567', platform = '0b5c2d1e-1111-2222-3333-444455556666';
  const cases = [
    [{ action: 'jira_create', project: 'PROJ', type: 'Task', summary: 'Export the widget report as CSV', description: '## Goal', parent: 'PROJ-1036', assignee: alice, priority: 'High',
      labels: ['ui', 'csv'], team: 'default', fields: { customfield_12345: 3, customfield_10050: { id: '10001' }, customfield_10099: ['a', { value: 'b' }] } },
    'Create a PROJ Task: Export the widget report as CSV', 'Create Issue',
    [['Parent', 'PROJ-1036'], ['Assignee', 'Alice Example', alice], ['Priority', 'High'], ['Labels', 'ui, csv'], ['Team', 'Widgets team', "jira_team's team"],
      ['Fields', [{ text: 'Story points: 3', tip: 'customfield_12345: 3' }, { text: 'Component: Backend', tip: 'customfield_10050: {"id":"10001"}' },
        { text: 'customfield_10099: a, b', tip: 'customfield_10099: ["a",{"value":"b"}]' }]]]],
    [{ action: 'jira_create', project: 'OPS', type: 'Epic', summary: 'Rotate keys', assignee: 'none' }, 'Create an OPS Epic: Rotate keys', 'Create Issue',
      [['Assignee', "the project's default"]]],
    [{ action: 'jira_create', project: 'OPS', type: 'Epic', summary: 'Rotate keys', assignee: 'me' }, 'Create an OPS Epic: Rotate keys', 'Create Issue', [['Assignee', 'you']]],
    [{ action: 'jira_update', key: 'PROJ-1040', priority: 'High', add_labels: ['ui'] }, 'Update PROJ-1040: priority High, + label ui', 'Update Issue', []],
    [{ action: 'jira_update', key: 'PROJ-1040', summary: 'Export as CSV', description: 'New', assignee: alice, add_labels: ['a', 'b'], remove_labels: ['wip'],
      parent: 'none', team: platform, due: '2026-11-03', sprint: 'Sprint 42', story_points: 1 },
    'Update PROJ-1040: summary, description, assign to Alice Example, + labels a, b, − label wip, no parent, team Platform, due 2026-11-03, sprint Sprint 42, 1 story point', 'Update Issue',
    [['Summary', 'Export as CSV'], ['Assignee', 'Alice Example', alice], ['Team', 'Platform', platform]]],
    [{ action: 'jira_update', key: 'PROJ-1040', assignee: 'me', team: 'default', due: 'none', sprint: 'none', story_points: 3, parent: 'PROJ-1', remove_labels: ['a', 'b'] },
      'Update PROJ-1040: assign to you, − labels a, b, parent PROJ-1, team Widgets team, no due date, no sprint, 3 story points', 'Update Issue',
      [['Team', 'Widgets team', "jira_team's team"]]],
    [{ action: 'jira_update', key: 'PROJ-1040', assignee: 'none', team: 'none' }, 'Update PROJ-1040: unassign, no team', 'Update Issue', []],
    [{ action: 'jira_transition', key: 'PROJ-1040', to: 'In Review', comment: 'PRs are up.' }, 'Move PROJ-1040 to In Review in Jira', 'Move in Jira', []],
    [{ action: 'jira_comment', key: 'PROJ-1040', body: 'Looks good.' }, 'Comment on PROJ-1040', 'Add Comment', []],
    [{ action: 'jira_link', key: 'PROJ-1040', target: 'PROJ-1041', type: 'Blocks' }, 'Link PROJ-1040: blocks PROJ-1041', 'Link Issues', []],
    [{ action: 'jira_link', key: 'PROJ-1040', target: 'PROJ-1041', type: 'Relates' }, 'Link PROJ-1040: relates to PROJ-1041', 'Link Issues', []],
    [{ action: 'jira_link', key: 'PROJ-1040', target: 'PROJ-1041', type: 'Duplicate' }, 'Link PROJ-1040: duplicates PROJ-1041', 'Link Issues', []],
    [{ action: 'gh_pr_comment', repo: 'acme/api', number: 175, body: 'LGTM' }, 'Comment on acme/api#175', 'Add Comment', [['PR', 'Renew the token · draft · by bob']]],
    [{ action: 'gh_pr_ready', repo: 'acme/web', number: 255 }, 'Mark acme/web#255 ready for review', 'Mark Ready',
      [['Then', 'Its ticket, if any, moves to In Review once none of its PRs is a draft, and its issue too in Jira'], ['PR', 'Widget report export link · draft · by you']]],
    [{ action: 'gh_pr_reviewers', repo: 'acme/api', number: 188, add: ['alice', 'bob'] }, 'Ask alice and bob to review acme/api#188', 'Request Review',
      [['PR', 'Retry on 502 · by alice']]],
    [{ action: 'gh_pr_reviewers', repo: 'acme/api', number: 188, remove: ['old'] }, 'Remove old from the reviewers of acme/api#188', 'Update Reviewers', [['PR', 'Retry on 502 · by alice']]],
    [{ action: 'gh_pr_reviewers', repo: 'acme/api', number: 188, add: ['a', 'b', 'c'], remove: ['old'] }, 'Change the reviewers of acme/api#188: + a, b, c, − old', 'Update Reviewers',
      [['PR', 'Retry on 502 · by alice']]],
    [{ action: 'gh_pr_edit', repo: 'acme/api', number: 188, title: 'Retry twice on 502', body: 'New', add_labels: ['bug'], remove_labels: ['wip'] },
      'Edit acme/api#188: title, description, + label bug, − label wip', 'Edit PR', [['New title', 'Retry twice on 502'], ['PR', 'Retry on 502 · by alice']]],
    [{ action: 'gh_run_rerun', repo: 'acme/api', run: 9876543210 }, 'Rerun the failed jobs of run 9876543210 in acme/api', 'Rerun Failed Jobs',
      [['Run', 'https://github.com/acme/api/actions/runs/9876543210']]],
    [{ action: 'gh_pr_review', repo: 'acme/api', number: 188, event: 'approve' }, "Approve alice's acme/api#188", 'Approve',
      [['Review', 'Approves it, as you, on GitHub'], ['PR', 'Retry on 502 · by alice']]],
    [{ action: 'gh_pr_review', repo: 'acme/api', number: 188, event: 'request_changes', body: 'Split it.' }, "Request changes on alice's acme/api#188", 'Request Changes',
      [['Review', 'Requests changes, as you, on GitHub'], ['PR', 'Retry on 502 · by alice']]],
    [{ action: 'gh_pr_review', repo: 'acme/api', number: 188, event: 'comment', body: 'Thoughts' }, "Review alice's acme/api#188 with a comment", 'Submit Review',
      [['Review', 'Comments, as you, on GitHub: it neither approves nor requests changes'], ['PR', 'Retry on 502 · by alice']]],
    [{ action: 'gh_pr_review', repo: 'acme/web', number: 255, event: 'approve' }, 'Approve your own acme/web#255', 'Approve',
      [['Review', 'Approves it, as you, on GitHub'], ['PR', 'Widget report export link · draft · by you']]],
  ];
  for (const [action, title, apply, details] of cases) {
    assert.strictEqual(a.actionTitle(action, ctx), title);
    assert.strictEqual(a.applyLabel(action), apply, title);
    assert.deepStrictEqual(a.actionDetails(action, ctx), details, title);
  }
  const long = { action: 'jira_create', project: 'PROJ', type: 'Story', summary: 'word '.repeat(30).trim() };
  assert.strictEqual(a.actionTitle(long), 'Create a PROJ Story: ' + 'word '.repeat(19) + 'word…', 'a long summary cut after a word');
  assert.deepStrictEqual(a.actionDetails(long)[0], ['Summary', long.summary], 'and shown whole below');
  assert.deepStrictEqual(a.actionDetails({ action: 'jira_create', project: 'PROJ', type: 'Task', summary: 'x', team: 'default' }, { jiraTeam: false })[0],
    ['Team', "jira_team's, which is not set: Workbench refuses it"]);
  // the names: none read where nothing reads them, pending, and failed
  const named = { action: 'jira_update', key: 'PROJ-1040', assignee: alice, team: platform };
  assert.deepStrictEqual([a.actionTitle(named), a.actionDetails(named)], ['Update PROJ-1040: assignee, team', [['Assignee', alice], ['Team', platform]]]);
  assert.deepStrictEqual(a.actionDetails(named, { namesOf: () => ({ pending: true }) }), [['Assignee', 'Naming it in Jira…', alice], ['Team', 'Naming it in Jira…', platform]]);
  assert.deepStrictEqual(a.actionDetails(named, { namesOf: () => ({ error: 'twg: the token expired' }) }),
    [['Assignee', 'an account Workbench could not name (0123…)', alice], ['Team', 'a team Workbench could not name (0b5c…)', platform]]);
  assert.deepStrictEqual(a.actionDetails({ action: 'jira_create', project: 'PROJ', type: 'Task', summary: 'x', fields: { customfield_12345: 3 } }, { namesOf: () => ({ pending: true }) }),
    [['Fields', 'Naming them in Jira…']]);
  assert.deepStrictEqual([a.namesQuery(named), a.namesQuery({ action: 'jira_create', project: 'PROJ', type: 'Task', summary: 'x', fields: { customfield_1: 1 }, team: 'default' }),
    a.namesQuery({ action: 'jira_update', key: 'PROJ-1040', assignee: 'me', team: 'none' }), a.namesQuery({ action: 'gh_pr_ready', repo: 'o/r', number: 1 })],
  [{ account: alice, team: platform }, { team: 'default', project: 'PROJ', type: 'Task' }, null, null]);
  // the pull request: not read yet, pending, refused by GitHub
  const review = { action: 'gh_pr_review', repo: 'acme/api', number: 194, event: 'approve' };
  assert.strictEqual(a.actionTitle(review, ctx), 'Approve acme/api#194', 'whose PR is not known yet');
  assert.deepStrictEqual(a.actionDetails(review, { targetOf: () => ({ pending: true }) })[1], ['PR', 'Reading it on GitHub…']);
  assert.deepStrictEqual(a.actionDetails(review, { targetOf: () => ({ known: true, pr: { error: "GraphQL: Could not resolve to a Repository with the name 'acme/web'. (repository)" } }) })[1],
    ['PR', 'GitHub shows you no such repository']);
  assert.deepStrictEqual(a.actionDetails(review, { targetOf: () => ({ known: true, pr: { error: 'GraphQL: Could not resolve to a PullRequest with the number of 194.' } }) })[1],
    ['PR', 'GitHub shows you no such pull request']);
  assert.deepStrictEqual(a.actionDetails(review, { targetOf: () => ({ error: 'gh: the token expired' }) })[1], ['PR', 'Not read: gh: the token expired']);
  assert.deepStrictEqual(a.actionDetails({ ...review, number: 99 }, ctx)[1], ['PR', 'Old · merged · by alice']);
  assert.deepStrictEqual(a.actionDetails(review)[1], undefined, 'no PR row where nothing reads PRs');
  assert.deepStrictEqual(['jira_create', 'jira_link', 'gh_pr_review', 'gh_run_rerun', 'open_pr', 'set_status'].map(x => a.writeTarget({ action: x })), ['Jira', 'Jira', 'GitHub', 'GitHub', '', '']);
});

test('a card offers no Apply where GitHub or Workbench would refuse it, saying why: your own pull request, one ready already, a repo Workbench does not know', () => {
  const ctx = { scope: 'board', targetOf };
  const cases = [
    [{ action: 'gh_pr_review', repo: 'acme/web', number: 255, event: 'approve' }, 'GitHub does not let you approve your own pull request'],
    [{ action: 'gh_pr_review', repo: 'acme/web', number: 255, event: 'request_changes', body: 'x' }, 'GitHub does not let you request changes on your own pull request'],
    [{ action: 'gh_pr_review', repo: 'acme/web', number: 255, event: 'comment', body: 'x' }, ''],
    [{ action: 'gh_pr_review', repo: 'acme/api', number: 188, event: 'approve' }, ''],
    [{ action: 'gh_pr_ready', repo: 'acme/api', number: 189 }, 'acme/api#189 is ready for review already'],
    [{ action: 'gh_pr_ready', repo: 'acme/api', number: 99 }, 'acme/api#99 is merged: there is nothing to mark ready'],
    [{ action: 'gh_pr_ready', repo: 'acme/api', number: 175 }, ''],
    [{ action: 'gh_pr_comment', repo: 'acme/website', number: 12, body: 'x' },
      'Workbench only writes to the repos of the pull requests it tracks and of the clones it works in; acme/website is neither'],
    [{ action: 'gh_run_rerun', repo: 'acme/website', run: 7 }, 'Workbench only writes to the repos of the pull requests it tracks and of the clones it works in; acme/website is neither'],
    [{ action: 'gh_run_rerun', repo: 'acme/api', run: 7 }, ''],
    [{ action: 'jira_comment', key: 'PROJ-1', body: 'x' }, ''],
  ];
  for (const [action, want] of cases) assert.strictEqual(a.cardRefusal(action, ctx), want, JSON.stringify(action));
  const ws = { scope: 'proj-12', root: '/w/PROJ-12', key: 'PROJ-12', targetOf };
  assert.strictEqual(a.cardRefusal({ action: 'gh_pr_comment', repo: 'acme/website', number: 12, body: 'x' }, ws),
    "From a workspace's Agent tab, Workbench only writes to that workspace's repos: those of the pull requests its ticket's ledger entry records and of the clones it works in; acme/website is neither",
    'a workspace\'s card, in ghwrite.go\'s words');
  assert.strictEqual(a.cardRefusal(cases[0][0], ws), 'GitHub does not let you approve your own pull request');
  const own = cases[0][0];
  for (const t of [{ pending: true }, { error: 'gh: no' }, { known: true, pr: { error: 'gh: no' } }]) assert.strictEqual(a.cardRefusal(own, { targetOf: () => t }), '', 'nothing read refuses nothing');
  assert.strictEqual(a.cardRefusal(own), '', 'nor where nothing reads');
});

test('previews the Markdown a write posts', () => {
  const md = '## Goal\n\nExport the widget report as **CSV**.';
  const cases = [
    [{ action: 'jira_create', project: 'PROJ', type: 'Task', summary: 's', description: md }, { label: 'Description', text: md }],
    [{ action: 'jira_update', key: 'PROJ-1040', description: md }, { label: 'New description', text: md }],
    [{ action: 'jira_transition', key: 'PROJ-1040', to: 'Done', comment: md }, { label: 'Comment', text: md }],
    [{ action: 'jira_comment', key: 'PROJ-1040', body: md }, { label: 'Comment', text: md }],
    [{ action: 'gh_pr_comment', repo: 'o/r', number: 1, body: md }, { label: 'Comment', text: md }],
    [{ action: 'gh_pr_edit', repo: 'o/r', number: 1, body: md }, { label: 'New description', text: md }],
    [{ action: 'gh_pr_review', repo: 'o/r', number: 1, event: 'comment', body: md }, { label: 'Review comment', text: md }],
  ];
  for (const [action, want] of cases) assert.deepStrictEqual(a.actionPreview(action), want, action.action);
  for (const action of [{ action: 'jira_create', project: 'PROJ', type: 'Task', summary: 's' }, { action: 'jira_link', key: 'A-1', target: 'A-2', type: 'Blocks' },
    { action: 'gh_pr_ready', repo: 'o/r', number: 1 }, { action: 'gh_pr_review', repo: 'o/r', number: 1, event: 'approve' }, { action: 'set_status', key: 'A-1', status: 'parked' }]) {
    assert.strictEqual(a.actionPreview(action), null, JSON.stringify(action));
  }
});

test('asks Workbench\'s route of each write, naming its card, with the fields of its action', () => {
  const cases = [
    [{ action: 'jira_create', project: 'PROJ', type: 'Task', summary: 's', labels: ['ui'], fields: { customfield_1: 2 } }, 'jira/create',
      { project: 'PROJ', type: 'Task', summary: 's', labels: ['ui'], fields: { customfield_1: 2 } }],
    [{ action: 'jira_update', key: 'PROJ-1040', priority: 'High', add_labels: ['ui'] }, 'jira/update', { key: 'PROJ-1040', priority: 'High', add_labels: ['ui'] }],
    [{ action: 'jira_transition', key: 'PROJ-1040', to: 'In Review', comment: 'c' }, 'jira/transition', { key: 'PROJ-1040', to: 'In Review', comment: 'c' }],
    [{ action: 'jira_comment', key: 'PROJ-1040', body: 'b' }, 'jira/comment', { key: 'PROJ-1040', body: 'b' }],
    [{ action: 'jira_link', key: 'PROJ-1040', target: 'PROJ-1041', type: 'Blocks' }, 'jira/link', { key: 'PROJ-1040', target: 'PROJ-1041', type: 'Blocks' }],
    [{ action: 'gh_pr_comment', repo: 'acme/api', number: 175, body: 'b' }, 'github/pr/comment', { repo: 'acme/api', number: 175, body: 'b' }],
    [{ action: 'gh_pr_ready', repo: 'acme/api', number: 175 }, 'github/pr/ready', { repo: 'acme/api', number: 175 }],
    [{ action: 'gh_pr_reviewers', repo: 'acme/api', number: 175, add: ['alice'] }, 'github/pr/reviewers', { repo: 'acme/api', number: 175, add: ['alice'] }],
    [{ action: 'gh_pr_edit', repo: 'acme/api', number: 175, title: 't' }, 'github/pr/edit', { repo: 'acme/api', number: 175, title: 't' }],
    [{ action: 'gh_run_rerun', repo: 'acme/api', run: 9 }, 'github/run/rerun', { repo: 'acme/api', run: 9 }],
    [{ action: 'gh_pr_review', repo: 'acme/api', number: 175, event: 'approve' }, 'github/pr/review', { repo: 'acme/api', number: 175, event: 'approve' }],
  ];
  assert.deepStrictEqual(cases.map(c => c[0].action), WRITES);
  const conv = '1f4a6c2e-0b9d-4c51-8e5a-2b7d9f1e3c60';
  for (const [action, path, body] of cases) assert.deepStrictEqual(a.writeRequest(action, conv, 'aaaa0001.3'), { path: `${path}?conv=${conv}&ref=aaaa0001.3`, body }, action.action);
  assert.strictEqual(a.writeRequest({ action: 'set_status', key: 'A-1', status: 'parked' }, conv, 'aaaa0001.0'), null);
});

test('tells the agent why the page refused a proposal: what it wrote, cut as an outcome takes it, and why', () => {
  const segs = a.parseAnswer(block('{"action": "jira_create", "project": "PROJ", "type": "Task", "summary": "x", "labels": ["needs review"]}') + '\n' +
    block('{"action": "jira_create", ') + '\n' + block(JSON.stringify({ action: 'jira_comment', key: 'PROJ-1', body: 'é'.repeat(20000), oops: true, label: [1] })), { scope: 'board' });
  assert.deepStrictEqual(segs.map(s => [s.kind, s.name, a.refusedTitle(s)]), [['refused', 'jira_create', 'Create a Jira issue'], ['refused', '', 'A proposal'],
    ['refused', 'jira_comment', 'Comment on a Jira issue']]);
  assert.strictEqual(segs[2].error, `body "${'é'.repeat(78)}… is not text, not blank, of at most 32 KiB`, 'a long value is cut in the reason');
  const comment = a.refusedOutcome('aaaa0001', segs[2]).action;
  assert.ok(comment.body.endsWith('…') && comment.body.length < 300 && comment.oops === true, 'an object is cut as an outcome is');
  assert.deepStrictEqual(a.refusedOutcome('aaaa0001', segs[0]), { ref: 'aaaa0001.0', ok: false, refused: true,
    action: { action: 'jira_create', project: 'PROJ', type: 'Task', summary: 'x', labels: ['needs review'] }, result: 'Jira labels can\'t hold spaces: "needs review"' });
  assert.deepStrictEqual(a.refusedOutcome('aaaa0001', segs[1]), { ref: 'aaaa0001.1', ok: false, refused: true, action: '{"action": "jira_create", ', result: 'The proposal is not one JSON object' });
  const big = a.parseAnswer(block('{"action": "jira_delete", "key": "PROJ-1", "why": "' + 'x'.repeat(5000) + '"}'), { scope: 'board' })[0];
  const told = a.refusedOutcome('aaaa0002', big);
  assert.ok(new TextEncoder().encode(JSON.stringify(told.action)).length <= 3600 && told.action.key === 'PROJ-1', 'a long proposal is cut as an outcome is');
  const notJSON = a.parseAnswer(block('{' + 'x'.repeat(5000)), { scope: 'board' })[0];
  assert.ok(a.refusedOutcome('aaaa0003', notJSON).action.endsWith('…') && a.refusedOutcome('aaaa0003', notJSON).action.length < 3600);
  assert.strictEqual(a.refusedTitle({ name: 'jira_delete' }), 'The action "jira_delete"');
});

test('keeps what an outcome tells the agent of its action within what agent.go takes', () => {
  const size = x => new TextEncoder().encode(JSON.stringify(x)).length;
  const small = { action: 'jira_comment', key: 'PROJ-1040', body: 'Looks good.' };
  assert.strictEqual(a.compactAction(small), small, 'a small action goes as it is');
  const desc = 'é'.repeat(16000);
  const big = { action: 'jira_create', project: 'PROJ', type: 'Task', summary: 'Export the report', description: desc, labels: ['ui'] };
  const got = a.compactAction(big);
  assert.ok(size(got) <= 3500, `${size(got)} bytes`);
  assert.deepStrictEqual({ ...got, description: '' }, { ...big, description: '' }, 'all but the text as it was');
  assert.ok(got.description.startsWith('éé') && got.description.endsWith('…') && got.description.length < 300);
  const huge = { action: 'jira_create', project: 'PROJ', type: 'Task', summary: '字'.repeat(255), description: 'x'.repeat(30000),
    labels: Array.from({ length: 20 }, (_, i) => 'l'.repeat(250) + i), fields: Object.fromEntries(Array.from({ length: 20 }, (_, i) => ['customfield_' + i, 'v'.repeat(1000)])) };
  const cut = a.compactAction(huge);
  assert.ok(size(cut) <= 3500, `${size(cut)} bytes`);
  assert.deepStrictEqual(Object.keys(cut), ['action', 'project', 'type', 'summary', 'description'], 'what names it, its long lists dropped');
  assert.ok(cut.summary.endsWith('…'));
  assert.ok(a.checkAction(cut, { scope: 'board' }).action, 'it still words as the action it was');
  const review = { action: 'gh_pr_review', repo: 'acme/api', number: 188, event: 'comment', body: 'b'.repeat(64 << 10) };
  const r = a.compactAction(review);
  assert.ok(size(r) <= 3500 && r.number === 188 && r.event === 'comment');
});

test('links what a card names: ticket keys to their details, pull requests and addresses to GitHub or Jira', () => {
  const keys = new Set(['PROJ-1040', 'PROJ-1047']);
  assert.deepStrictEqual(a.linkSpans('Link PROJ-1040: blocks PROJ-1041', keys), [{ text: 'Link ' }, { key: 'PROJ-1040' }, { text: ': blocks PROJ-1041' }]);
  assert.deepStrictEqual(a.linkSpans("Approve alice's acme/api#188 now", keys), [{ text: "Approve alice's " }, { pr: PR188, text: 'acme/api#188' }, { text: ' now' }]);
  assert.deepStrictEqual(a.linkSpans('Commented on acme/api#175: https://github.com/acme/api/pull/175#issuecomment-9.', keys),
    [{ text: 'Commented on ' }, { pr: PR175, text: 'acme/api#175' }, { text: ': ' }, { url: 'https://github.com/acme/api/pull/175#issuecomment-9' }, { text: '.' }]);
  assert.deepStrictEqual(a.linkSpans('UTF-8 and api#175 and x/y/z#1 stay text', keys), [{ text: 'UTF-8 and api#175 and x/y/z#1 stay text' }]);
  assert.deepStrictEqual(a.linkSpans('', keys), [{ text: '' }]);
  assert.deepStrictEqual(a.outcomeParts('Created PROJ-1047: https://example.atlassian.net/browse/PROJ-1047'), { text: 'Created PROJ-1047', url: 'https://example.atlassian.net/browse/PROJ-1047' });
  assert.deepStrictEqual(a.outcomeParts('Moved PROJ-1040 to Done in Jira'), { text: 'Moved PROJ-1040 to Done in Jira', url: '' });
  assert.deepStrictEqual(a.outcomeParts('Not created: see https://x.test/a for more'), { text: 'Not created: see https://x.test/a for more', url: '' }, 'only an address that ends it');
  assert.strictEqual(a.createdKey('Created PROJ-1047: https://example.atlassian.net/browse/PROJ-1047'), 'PROJ-1047');
  assert.strictEqual(a.createdKey('Created PROJ-1047, in To Do; could not set its team: x: https://example.atlassian.net/browse/PROJ-1047'), 'PROJ-1047');
  assert.strictEqual(a.createdKey('Not created: PROJ-1047 exists'), '');
  assert.deepStrictEqual(a.actionKeys({ action: 'jira_link', key: 'PROJ-1040', target: 'PROJ-1041', type: 'Blocks' }), ['PROJ-1040', 'PROJ-1041']);
  assert.deepStrictEqual(a.actionKeys({ action: 'jira_create', project: 'PROJ', type: 'Task', summary: 's', parent: 'PROJ-1036' }), ['PROJ-1036']);
  assert.deepStrictEqual(a.actionKeys({ action: 'jira_update', key: 'PROJ-1040', parent: 'none' }), ['PROJ-1040']);
  assert.deepStrictEqual(a.actionKeys({ action: 'set_status', key: 'nt-fix-login', status: 'parked' }), ['nt-fix-login']);
  assert.deepStrictEqual(a.actionKeys({ action: 'gh_pr_ready', repo: 'o/r', number: 1 }), []);
  assert.deepStrictEqual([a.prOfAction({ action: 'gh_pr_review', repo: 'acme/api', number: 188, event: 'approve' }), a.prOfAction({ action: 'gh_run_rerun', repo: 'o/r', run: 1 }),
    a.prOfAction({ action: 'jira_comment', key: 'A-1', body: 'b' })], [PR188, '', '']);
});

test('applies a write once: never again once done, nor retried once failed, nor while it is applied, refused or unknown, as the views are and the other actions retry', () => {
  const write = { action: 'jira_comment', key: 'PROJ-1040', body: 'b' }, view = { action: 'open_ticket', key: 'A-1' }, move = { action: 'set_status', key: 'A-1', status: 'parked' };
  const states = ['ready', 'busy', 'live', 'done', 'failed', 'dismissed', 'refused', 'unknown'];
  assert.deepStrictEqual(states.map(s => a.canApply(s, write)), [true, false, false, false, false, false, false, false]);
  assert.deepStrictEqual(states.map(s => a.canApply(s, view)), [true, false, false, true, true, false, false, false]);
  assert.deepStrictEqual(states.map(s => a.canApply(s, move)), [true, false, false, false, true, false, false, false]);
  assert.match(a.NO_ANSWER, /may still be applying it: reload to see how it went/);
});

// ---- b4panes round 3 (D-01, D-04, D-05, D-06)

test('a message typed while the agent answers queues, joins an earlier one, and goes when the answer ends whole', () => {
  const U = require('../web/agentutil.js');
  assert.deepStrictEqual(U.queueAdd(null, ' and the tests? ', []), { text: 'and the tests?', images: [] });
  assert.deepStrictEqual(U.queueAdd({ text: 'a', images: ['x'] }, 'b', ['y']), { text: 'a\n\nb', images: ['x', 'y'] });
  assert.strictEqual(U.queueAdd(null, '  ', []), null);
  const q = { text: 'next', images: [] }, user = { role: 'user', text: 'q' };
  assert.deepStrictEqual([
    { queued: null, running: true },
    { queued: q, running: true },
    { queued: q, asking: { text: 'x' } },
    { queued: q, messages: [user, { role: 'assistant', text: 'done' }] },
    { queued: q, messages: [user, { role: 'assistant', text: '', error: 'stopped' }] },
    { queued: q, messages: [user, { role: 'assistant', text: '', error: 'boom' }] },
    { queued: q, messages: [user] },
  ].map(U.queueNext), ['', 'wait', 'wait', 'send', 'hold', 'hold', 'hold']);
});

test('a turn that ended short: stopped is quiet, a failure one sentence with the raw text for Details', () => {
  const U = require('../web/agentutil.js');
  assert.deepStrictEqual(U.turnError('stopped'), { quiet: true, text: 'Stopped by you', details: '' });
  const raw = 'API Error: 529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}';
  assert.deepStrictEqual(U.turnError(raw), { quiet: false, text: 'The model is overloaded. Try again in a moment.', details: raw });
  assert.deepStrictEqual(U.turnError('{"type":"error","error":{"type":"weird"}}'), { quiet: false, text: 'The answer failed.', details: '{"type":"error","error":{"type":"weird"}}' });
  assert.deepStrictEqual(U.turnError('The agent is not installed'), { quiet: false, text: 'The agent is not installed', details: '' });
  assert.deepStrictEqual(U.turnError(''), { quiet: false, text: '', details: '' });
  // CX-02: the server's words start in lower case, as Go's errors do; the chat's line is a sentence
  assert.deepStrictEqual(U.turnError('claude ended without an answer'), { quiet: false, text: 'Claude ended without an answer', details: '' });
  assert.deepStrictEqual(U.turnError('codex ended without an answer (exit status 2): error: unexpected argument'),
    { quiet: false, text: 'Codex ended without an answer (exit status 2): error: unexpected argument', details: '' });
});

test('a relative link without a line opens the file at line 1; web links, anchors and climbing paths are not files', () => {
  const U = require('../web/agentutil.js');
  assert.deepStrictEqual(['web/src/api.ts', './main.go', 'api/export.go#L12', 'api/export.go#L12-L20', 'a%20b/c.md', 'https://example.test/x', '#top', '/etc/passwd', '../secret', 'dir/', ''].map(U.fileTarget),
    ['web/src/api.ts:1', 'main.go:1', 'api/export.go:12', 'api/export.go:12-20', '', '', '', '', '', '', '']);
});

test('the intro of a chat names its own agent and compares it with no other tool', () => {
  const fs = require('node:fs'), path = require('node:path');
  for (const f of ['agentutil.js', 'agent.js']) assert.ok(!/as Claude Code does/.test(fs.readFileSync(path.join(__dirname, '..', 'web', f), 'utf8')), f);
});

test('imageTarget: a picture of the workspace an answer shows inline, nothing else', () => {
  assert.deepStrictEqual(['shots/before.png', './a/b.JPG?raw=1', 'docs/flow.svg#x', 'api/export.go', 'https://example.test/x.png', '/abs/x.png', '../x.png', ''].map(a.imageTarget),
    ['shots/before.png', 'a/b.JPG', 'docs/flow.svg', '', '', '', '', '']);
  assert.ok(a.SHORT_PANE > 250 && a.SHORT_PANE < 420);
});

test('the Agent tab applies a card only on a press of its Apply button, no key of its own', () => {
  const src = read('web', 'agent.js');
  const calls = [...src.matchAll(/\bcardAct\(/g)].map(m => src.slice(src.lastIndexOf('\n', m.index) + 1, src.indexOf('\n', m.index)).trim());
  assert.strictEqual(calls.length, 2, 'cardAct is defined once and called once');
  assert.match(calls[1], /^default: if \(card && c && \(b\.dataset\.ag === 'apply' \|\| b\.dataset\.ag === 'dismiss'\)\) cardAct\(/);
  const handler = src.lastIndexOf("addEventListener('", src.indexOf(calls[1]));
  assert.strictEqual(src.slice(handler, handler + 24), "addEventListener('click'", 'from the click listener');
  assert.strictEqual([...src.matchAll(/(?<!function )\bapply\(c, ref, /g)].length, 1, 'apply runs from cardAct alone');
});

test("a start card says it moves its Jira issue wherever the board's start does: every scope but Today's", () => {
  const src = read('web', 'agent.js');
  assert.match(src, /const openTodo = c\.scope === TODAY \? new Set\(\) : openIssues\(\);/);
  const start = { action: 'start_ticket', key: 'PROJ-12' };
  assert.deepStrictEqual(a.actionDetails(start, { scope: '/ws/PROJ-12', jiraMove: true }).find(([k]) => k === 'Jira'), ['Jira', 'also moves PROJ-12 from To Do to In Progress']);
  assert.deepStrictEqual(a.actionDetails(start, { scope: 'today', jiraMove: true }).find(([k]) => k === 'Jira'), ['Jira', 'stays as it is']);
});

test('Ask the agent never overwrites what the composer holds (Z7-01)', () => {
  assert.strictEqual(a.composerWith('', 'Explain this change', false), 'Explain this change');
  assert.strictEqual(a.composerWith('  \n', 'Why retry here?', true), 'Why retry here?');
  assert.strictEqual(a.composerWith('my own half-typed question', 'Explain this change', false), 'my own half-typed question', 'the default ask: the chip says it');
  assert.strictEqual(a.composerWith('my own half-typed question \n', 'Why retry here?', true), 'my own half-typed question\n\nWhy retry here?');
});
