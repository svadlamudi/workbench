// Tests for web/sessutil.js: a workspace is all its sessions (D40). The state of each session, the
// workspace's one state by the precedence, the asks across sessions, the step raised or stopped by a
// session other than the agent's own, and the rows a card lists.
const test = require('node:test');
const assert = require('node:assert');
const u = require('../web/sessutil.js');
const S = require('../web/steputil.js');
const chip = require('../web/chiputil.js');

const NOW = Date.parse('2026-01-10T12:00:00Z');
const ago = min => new Date(NOW - min * 60000).toISOString();
const claude = (name, state, over = {}) => ({ id: 'id-' + name, agent: 'claude', state, since: ago(5), tmux: { session: name, kind: 'claude', role: 'adhoc', ...(over.tmux || {}) }, ...over, ...(over.tmux ? { tmux: { session: name, kind: 'claude', ...over.tmux } } : {}) });
const died = (name, code) => claude(name, 'exited', { tmux: { dead: true, deadStatus: code } });
const shell = (name, state = 'working') => ({ id: 'tmux:' + name, agent: 'shell', state, tmux: { session: name, kind: 'shell' } });
const ask = (kind, title, session = '') => ({ id: `${kind}:${title}`, kind, title, session, state: 'open' });
const step = (word, actor, tone, next = '') => ({ word, actor, tone, next, primary: '', count: 0 });
const states = rows => rows.map(r => `${r.label}:${r.state}`);

test('each precedence edge: the first state any session or the step is in wins', () => {
  const cases = [
    [['need', 'stop', 'work', 'wait', 'idle', 'done'], '', 'need'],
    [['stop', 'work', 'wait', 'idle', 'done'], '', 'stop'],
    [['work', 'wait', 'idle', 'done'], '', 'work'],
    [['wait', 'idle', 'done'], '', 'wait'],
    [['idle', 'done'], '', 'idle'],
    [['done', 'done'], 'done', 'done'],
    [['done', 'done'], 'idle', 'idle'],
    [['done', 'idle'], 'done', 'idle'],
    [['done'], 'work', 'work'],
    [['work'], 'need', 'need'],
    [['work'], 'stop', 'stop'],
    [['idle'], 'wait', 'wait'],
    [[], '', 'idle'],
    [[], 'done', 'done'],
    [['bogus'], '', 'idle'],
  ];
  for (const [sessions, st, want] of cases) assert.strictEqual(u.aggregate(sessions, st), want, `${sessions.join()} + step ${st || 'none'}`);
});

test('inside its workspace a session is named without the workspace: its title, else its kind and number', () => {
  const cases = [
    [claude('PROJ-1-1', 'idle'), 'PROJ-1', 'Session 1'],
    [claude('PROJ-1-12', 'idle'), 'PROJ-1', 'Session 12'],
    [claude('nt-tidy-up-the-long-fixture-names-2', 'idle'), 'nt-tidy-up-the-long-fixture-names', 'Session 2'],
    [claude('PROJ-1-claude', 'idle'), 'PROJ-1', 'Ticket agent'],
    [claude('PROJ-1-4', 'idle', { tmux: { role: 'ticket' } }), 'PROJ-1', 'Ticket agent'],
    [claude('PROJ-1-3', 'idle', { tmux: { role: 'review' } }), 'PROJ-1', 'Reviewer'],
    [claude('PROJ-1-3', 'idle', { tmux: { role: 'reviewer' } }), 'PROJ-1', 'Reviewer'],
    [{ agent: 'codex', state: 'idle', tmux: { session: 'PROJ-1-codex', kind: 'codex' } }, 'PROJ-1', 'Codex'],
    [{ agent: 'codex', state: 'idle', tmux: { session: 'PROJ-1-codex-2', kind: 'codex' } }, 'PROJ-1', 'Codex 2'],
    [claude('PROJ-1-2', 'idle', { transcript: { title: 'Fix the flaky export test' } }), 'PROJ-1', 'Fix the flaky export test'],
    [claude('PROJ-1-qa-run', 'idle'), 'PROJ-1', 'qa-run'],
    [claude('elsewhere-7', 'idle'), 'PROJ-1', 'elsewhere-7'],
    [claude('PROJ-1-1', 'idle'), '', 'PROJ-1-1'],
  ];
  for (const [s, ws, want] of cases) assert.strictEqual(u.shortOf(s, ws), want, `${u.nameOf(s)} in ${ws || 'no workspace'}`);
  const long = 'nt-tidy-up-the-very-long-invoice-fixture-names-and-readme';
  const m = u.summary({ name: long, sessions: [claude(long + '-1', 'waiting'), claude(long + '-2', 'waiting')], asks: [] }, { now: NOW });
  assert.deepStrictEqual(m.rows.map(r => r.short).sort(), ['Session 1', 'Session 2'], 'the rows of a long workspace tell its sessions apart');
  assert.deepStrictEqual(m.rows.map(r => r.label).sort(), [long + '-1', long + '-2'], 'the full name stays the row\'s label, for its tip and its terminal');
  const names = [...u.html(m.rows).matchAll(/class="ssn">([^<]*)</g)].map(x => x[1]).sort();
  assert.deepStrictEqual(names, ['Session 1', 'Session 2']);
});

test('a card lists the sessions that ask, stopped or work; the ones at rest fold into one quiet line', () => {
  const rows = u.rowsOf([claude('P-1', 'working'), claude('P-2', 'idle', { detail: 'interrupted' }), claude('P-3', 'idle', { detail: 'interrupted' }), claude('P-4', 'waiting'), died('P-5', 1), died('P-6', 0)], { ws: 'P', now: NOW, quiet: true });
  const parts = u.split(rows);
  assert.deepStrictEqual(parts.live.map(r => `${r.short}:${r.state}`), ['Session 4:need', 'Session 5:stop', 'Session 1:work']);
  assert.deepStrictEqual(parts.quiet.map(r => r.state).sort(), ['done', 'idle', 'idle']);
  const html = u.html(rows);
  assert.deepStrictEqual([...html.matchAll(/class="ssn">([^<]*)</g)].map(x => x[1]), ['Session 4', 'Session 5', 'Session 1']);
  assert.match(html, /class="ssr ssm ssq"[^>]*>\+3 idle</);
  assert.doesNotMatch(html, /interrupted<\/span>/, 'no row of its own for a session at rest');
  const resting = u.html(u.rowsOf([claude('P-2', 'idle', { detail: 'interrupted' }), claude('P-3', 'idle', { detail: 'interrupted' })], { ws: 'P', now: NOW, quiet: true }));
  assert.match(resting, />2 idle sessions</);
  assert.strictEqual((resting.match(/class="ssn"/g) || []).length, 0);
  assert.deepStrictEqual([u.quietLine(0, false), u.quietLine(1, true), u.quietLine(1, false)], ['', '1 idle session', '+1 idle']);
  assert.strictEqual(u.html([]), '');
});

test('in a parked workspace no session counts as stopped: parking is what ended them', () => {
  const it = { key: 'P', parked: true, sessions: [died('P-1', 1), died('P-2', 137)], asks: [], step: step('Parked', 'none', 'idle') };
  const m = u.summary(it, { now: NOW });
  assert.deepStrictEqual([m.state, m.tone, m.rows.map(r => r.state), u.split(m.rows).live.length], ['idle', 'idle', ['done', 'done'], 0]);
  assert.strictEqual(u.summary({ ...it, parked: false }, { now: NOW }).state, 'stop', 'the same sessions stop a workspace that is not parked');
});

test('a name too long for its row is cut in the middle, keeping the end that tells it apart', () => {
  assert.strictEqual(u.midClip('Session 2'), 'Session 2');
  assert.strictEqual(u.midClip('abcdefghijklmnopqrstuvwxyz-1', 11), 'abcde…xyz-1');
  const a = u.midClip('Investigate the flaky export of invoices, attempt 1'), b = u.midClip('Investigate the flaky export of invoices, attempt 2');
  assert.ok(a.length <= 24 && b.length <= 24 && a !== b && a.endsWith('attempt 1') && b.endsWith('attempt 2'), `${a} | ${b}`);
  const rows = u.rowsOf([claude('X-1', 'idle', { transcript: { title: 'Investigate the flaky export of invoices, attempt 1' } })], { ws: 'X', now: NOW });
  assert.match(u.html(rows), /class="ssn">Investigate…, attempt 1</);
});

test('a session\'s own state: asking, stopped mid-work, working, blocked, idle, done', () => {
  const cases = [
    ['waiting on a prompt', claude('a', 'waiting'), {}, 'need'],
    ['its turn ended', claude('a', 'idle'), {}, 'need'],
    ['its turn ended in a workspace whose step is not yours', claude('a', 'idle'), { quiet: true }, 'idle'],
    ['waiting at its prompt asks, whatever the step says', claude('a', 'waiting'), { quiet: true }, 'need'],
    ['waiting at its prompt in a workspace that keeps prompts back', claude('a', 'waiting'), { quiet: true, hush: true }, 'idle'],
    ['an ask of its own', claude('a', 'working'), { asks: [ask('question', 'Which repo?')] }, 'need'],
    ['only blocked asks', claude('a', 'idle', { detail: 'interrupted' }), { asks: [ask('blocked', 'on the dev env')] }, 'wait'],
    ['working', claude('a', 'working'), {}, 'work'],
    ['starting', claude('a', 'starting'), {}, 'work'],
    ['a background shell of its own', claude('a', 'idle', { detail: 'background shell' }), {}, 'work'],
    ['interrupted', claude('a', 'idle', { detail: 'interrupted' }), {}, 'idle'],
    ['at rest once the step is done', claude('a', 'idle', { detail: 'interrupted' }), { finished: true }, 'done'],
    ['died on a failure', died('a', 1), {}, 'stop'],
    ['died on a failure the activity tells of', claude('a', 'exited', { tmux: { dead: true } }), { activity: { exitCode: 137 } }, 'stop'],
    ['exited cleanly', died('a', 0), {}, 'done'],
    ['ended outside the terminals', claude('a', 'exited'), {}, 'done'],
    ['a dead session asks nothing', died('a', 1), { asks: [ask('turn', 'Your turn')] }, 'stop'],
  ];
  for (const [name, s, ctx, want] of cases) assert.strictEqual(u.stateOf(s, ctx), want, name);
});

test('plain shells never count; claude and codex terminals do', () => {
  const rows = u.rowsOf([shell('PROJ-1-sh'), claude('PROJ-1-claude', 'idle', { detail: 'interrupted' }), { id: 'tmux:PROJ-1-codex-2', agent: 'codex', state: 'working', tmux: { session: 'PROJ-1-codex-2', kind: 'codex' } }], { now: NOW });
  assert.deepStrictEqual(states(rows), ['codex 2:work', 'PROJ-1-claude:idle']);
  assert.strictEqual(u.aggregate(u.rowsOf([shell('PROJ-1-sh', 'working')], { now: NOW }).map(r => r.state)), 'idle');
});

test('mixed workspaces: one working and one asking needs you; one stopped and one idle is stopped', () => {
  const item = (sessions, asks, st) => ({ path: '/w/PROJ-1', key: 'PROJ-1', agents: sessions, asks, step: st });
  const cases = [
    ['working + asking', item([claude('PROJ-1-claude', 'working'), claude('PROJ-1-2', 'waiting', { waitingFor: 'permission to run make' })], [ask('waiting', 'Allow make?', 'id-PROJ-1-2')], step('Reply', 'you', 'you')),
      'need', ['PROJ-1-2:need', 'PROJ-1-claude:work']],
    ['stopped + idle', item([claude('PROJ-1-claude', 'idle', { detail: 'interrupted' }), died('PROJ-1-2', 1)], [], step('Stopped', 'none', 'fail')), 'stop', ['PROJ-1-2:stop', 'PROJ-1-claude:idle']],
    ['stopped + working', item([claude('PROJ-1-claude', 'working'), died('PROJ-1-2', 2)], [], step('Stopped', 'none', 'fail')), 'stop', ['PROJ-1-2:stop', 'PROJ-1-claude:work']],
    ['asking + stopped', item([claude('PROJ-1-claude', 'waiting'), died('PROJ-1-2', 1)], [ask('waiting', 'Allow?', 'id-PROJ-1-claude')], step('Reply', 'you', 'you')), 'need', ['PROJ-1-claude:need', 'PROJ-1-2:stop']],
    ['working + idle', item([claude('PROJ-1-claude', 'idle', { detail: 'interrupted' }), claude('PROJ-1-2', 'working')], [], step('Working', 'agent', 'work')), 'work', ['PROJ-1-2:work', 'PROJ-1-claude:idle']],
    ['a step that is done with a session still at work is not done', item([died('PROJ-1-claude', 0), claude('PROJ-1-2', 'working')], [], step('Done', 'none', 'done')), 'work', ['PROJ-1-2:work', 'PROJ-1-claude:done']],
    ['done only when the step and every session are', item([died('PROJ-1-claude', 0), claude('PROJ-1-2', 'idle', { detail: 'interrupted' })], [], step('Done', 'none', 'done')), 'done', ['PROJ-1-2:done', 'PROJ-1-claude:done']],
    ['sessions all done under a step that is not', item([died('PROJ-1-claude', 0)], [], step('Idle', 'agent', 'idle')), 'idle', ['PROJ-1-claude:done']],
    ['blocked on others with an idle session', item([claude('PROJ-1-claude', 'idle', { detail: 'interrupted' })], [], step('Blocked', 'others', 'wait')), 'wait', ['PROJ-1-claude:idle']],
    ['no session at all follows the step', item([], [], step('Review', 'you', 'you')), 'need', []],
  ];
  for (const [name, it, want, rows] of cases) {
    const m = u.summary(it, { now: NOW });
    assert.deepStrictEqual([m.state, states(m.rows)], [want, rows], name);
    assert.strictEqual(m.tone, u.TONE[want], name);
  }
});

test('asks are collected across sessions, the most urgent session\'s first, each once: what "1 of N" cycles', () => {
  const a = ask('question', 'Which repo?', 'id-PROJ-1-2'), b = ask('waiting', 'Allow make?', 'PROJ-1-claude'), c = ask('gate', 'on the plan');
  const it = { path: '/w/PROJ-1', key: 'PROJ-1', agents: [claude('PROJ-1-claude', 'waiting', { since: ago(9) }), claude('PROJ-1-2', 'waiting', { since: ago(2) })], asks: [c, b, a], step: step('Decide', 'you', 'you') };
  const m = u.summary(it, { now: NOW });
  assert.deepStrictEqual(m.asks.map(x => x.title), ['Which repo?', 'Allow make?', 'on the plan']);
  assert.deepStrictEqual(m.rows.map(r => [r.label, r.text]), [['PROJ-1-2', 'Which repo?'], ['PROJ-1-claude', 'Allow make?']]);
  const counts = [0, 1, 2].map(at => chip.chipOf({ ...it, stage: { steps: [] } }, { now: NOW, askAt: at }).count);
  assert.deepStrictEqual(counts, [{ at: 1, of: 3 }, { at: 2, of: 3 }, { at: 3, of: 3 }]);
});

test('a row tells its name, what it does and since when', () => {
  const sessions = [
    claude('PROJ-1-claude', 'working', { since: ago(4), transcript: { title: 'Run the gates' } }),
    claude('PROJ-1-2', 'working', { since: ago(1) }),
    died('PROJ-1-3', 1),
    claude('PROJ-1-4', 'waiting', { waitingFor: 'permission', since: ago(90) }),
  ];
  const acts = { 'id-PROJ-1-claude': { lastLine: 'Bash Run gates', writing: '' }, 'id-PROJ-1-2': { writing: '/w/PROJ-1/api/internal/upload/retry.go', lastLine: 'Edit retry.go' }, 'id-PROJ-1-3': { exitReason: 'usage limit reached', exitCode: 1 } };
  const rows = u.rowsOf(sessions, { activities: acts, now: NOW });
  assert.deepStrictEqual(rows.map(r => [r.label, r.state, r.glyph, r.text, r.age]), [
    ['PROJ-1-4', 'need', 'dot', 'permission', '1h'],
    ['PROJ-1-3', 'stop', 'x', 'usage limit reached', '5m'],
    ['PROJ-1-2', 'work', 'dot', 'writing upload/retry.go', '1m'],
    ['PROJ-1-claude', 'work', 'dot', 'Bash Run gates', '4m'],
  ]);
  assert.match(rows[3].tip, /^PROJ-1-claude \(Run the gates\): Working, Bash Run gates, 4m\. Click opens its terminal$/);
  assert.strictEqual(u.rowsOf([died('PROJ-1-3', 2)], { now: NOW })[0].text, 'exit 2');
});

test('the rows draw four at most, then "+N more", each naming its terminal', () => {
  const rows = u.rowsOf([1, 2, 3, 4, 5, 6].map(n => claude(`PROJ-1-${n}`, 'working', { since: ago(n) })), { now: NOW });
  const html = u.html(rows, { icon: name => `<svg data-i="${name}"></svg>` });
  assert.deepStrictEqual([...html.matchAll(/data-sess="([^"]*)"/g)].map(m => m[1]), ['PROJ-1-1', 'PROJ-1-2', 'PROJ-1-3', 'PROJ-1-4', '']);
  assert.match(html, /\+2 more/);
  assert.doesNotMatch(u.html(rows.slice(0, 4)), /more/);
  assert.strictEqual(u.html([]), '');
  assert.match(u.html(u.rowsOf([claude('a<b', 'working')], { now: NOW })), /a&lt;b/);
});

// ---- the step reads its sessions (steputil.stepOf with sessutil.flags as item.crew's)

const BUILD = ['research', 'plan', 'implement', 'qa', 'review', 'ship'];
const ticketItem = (sessions, own, asks = [], over = {}) => {
  const f = u.flags(sessions, own, {});
  const ownDead = !!own && u.isDead(own);
  return { path: '/w/PROJ-1', key: 'PROJ-1', kind: 'ticket', ticket: { key: 'PROJ-1', status: 'implementing', column: 'in-progress', repos: [] }, stage: { cur: 'implement', steps: BUILD.map(id => ({ id, label: id, cur: id === 'implement' })) },
    agents: sessions, sessions, asks, state: ownDead && u.diedMidWork(own) ? 'fail' : sessions.some(s => s.state === 'working') ? 'work' : 'idle', agentWorking: sessions.some(s => s.state === 'working'),
    crew: { pending: '', dead: ownDead, session: own ? u.nameOf(own) : '', ...f }, ...over };
};
const told = it => { const st = S.stepOf(it, { candidates: [{ id: 'resume', label: 'Resume' }, { id: 'answer-ask', label: 'Reply…' }] }); return [st.word, st.tone, st.primary]; };

test('the step: what a live session asks comes before a session that stopped', () => {
  const own = claude('PROJ-1-claude', 'waiting'), other = died('PROJ-1-2', 1);
  assert.deepStrictEqual(told(ticketItem([own, other], own, [ask('waiting', 'Allow make?', 'id-PROJ-1-claude')])), ['Reply', 'you', 'answer-ask']);
  const dead = died('PROJ-1-claude', 1), live = claude('PROJ-1-2', 'waiting');
  assert.deepStrictEqual(told(ticketItem([dead, live], dead, [ask('turn', 'Your turn', 'id-PROJ-1-claude'), ask('question', 'Which repo?', 'id-PROJ-1-2')])), ['Answer', 'you', 'answer-ask']);
});

test('the step: a live session at its prompt with no ask of its own comes before a stop too, then the lift makes it yours', () => {
  const own = claude('PROJ-1-claude', 'working'), other = died('PROJ-1-2', 1), third = claude('PROJ-1-3', 'waiting', { waitingFor: 'Pick a repo' });
  const it = ticketItem([own, other, third], own);
  const st = S.stepOf(it, {});
  assert.deepStrictEqual([st.word, st.tone], ['Working', 'work']);
  const m = u.summary({ ...it, step: st }, { now: NOW }), up = u.lift(st, m);
  assert.deepStrictEqual([m.state, states(m.rows), up.word, up.actor, up.session], ['need', ['PROJ-1-3:need', 'PROJ-1-2:stop', 'PROJ-1-claude:work'], 'Reply', 'you', 'PROJ-1-3']);
});

test('the step: a session other than the agent\'s own that died mid-work stops the workspace, working or not', () => {
  const own = claude('PROJ-1-claude', 'working'), other = died('PROJ-1-2', 1);
  const it = ticketItem([own, other], own);
  const st = S.stepOf(it, { candidates: [{ id: 'resume', label: 'Resume' }] });
  assert.deepStrictEqual([st.word, st.tone, st.primary, st.next], ['Stopped', 'fail', '', 'PROJ-1-2 stopped mid-work: open its terminal']);
  assert.strictEqual(u.summary({ ...it, step: st }, { now: NOW }).state, 'stop');
  const yours = S.stepOf(ticketItem([own, other], own, [ask('gate', 'on the plan')]), { candidates: [{ id: 'plan-answers', label: 'Decide…' }] });
  assert.deepStrictEqual([yours.word, yours.actor, yours.primary], ['Decide', 'you', 'plan-answers'], 'what waits on you comes first');
});

test('the step: the agent\'s own stop still wins over its own ended turn, and a clean exit of another session stops nothing', () => {
  const dead = died('PROJ-1-claude', 1);
  assert.deepStrictEqual(told(ticketItem([dead], dead, [ask('turn', 'Your turn', 'id-PROJ-1-claude')])), ['Stopped', 'fail', 'resume']);
  const own = claude('PROJ-1-claude', 'working'), gone = died('PROJ-1-2', 0);
  assert.deepStrictEqual(told(ticketItem([own, gone], own)), ['Working', 'work', '']);
});

test('lift: a session at its prompt makes the step yours, one at work raises a step that rests, and nothing else', () => {
  const it = (st, sessions) => ({ path: '/w/r', key: '', kind: 'review', agents: sessions, asks: [], step: st });
  const raised = (st, sessions) => { const item = it(st, sessions), out = u.lift(st, u.summary(item, { now: NOW })); return [out.word, out.tone, out.actor, out === st]; };
  assert.deepStrictEqual(raised(step('Watching', 'others', 'idle'), [claude('rv-2', 'working')]), ['Working', 'work', 'agent', false]);
  assert.deepStrictEqual(raised(step('Done', 'none', 'done'), [claude('rv-2', 'working')]), ['Working', 'work', 'agent', false]);
  assert.deepStrictEqual(raised(step('Review', 'you', 'you'), [claude('rv-2', 'working')]), ['Review', 'you', 'you', true]);
  assert.deepStrictEqual(raised(step('Stopped', 'none', 'fail'), [claude('rv-2', 'working')]), ['Stopped', 'fail', 'none', true]);
  assert.deepStrictEqual(raised(step('Working', 'agent', 'work'), [claude('rv-2', 'working')]), ['Working', 'work', 'agent', true]);
  assert.deepStrictEqual(raised(step('Idle', 'none', 'idle'), [shell('sh')]), ['Idle', 'idle', 'none', true]);
  const asked = (st, sessions, kind = 'ticket') => { const item = { ...it(st, sessions), kind }, out = u.lift(st, u.summary(item, { now: NOW })); return [out.word, out.tone, out.actor, out.next, out.session || '']; };
  const prompt = claude('PROJ-1-2', 'waiting', { waitingFor: 'Allow make test?' });
  assert.deepStrictEqual(asked(step('Working', 'agent', 'work'), [claude('PROJ-1-claude', 'working'), prompt]), ['Reply', 'you', 'you', 'PROJ-1-2: Allow make test?', 'PROJ-1-2']);
  assert.deepStrictEqual(asked(step('Done', 'none', 'done'), [prompt]), ['Reply', 'you', 'you', 'PROJ-1-2: Allow make test?', 'PROJ-1-2']);
  assert.deepStrictEqual(asked(step('Paused', 'none', 'idle'), [prompt]).slice(0, 2), ['Paused', 'idle']);
  assert.deepStrictEqual(asked(step('Stopped', 'none', 'fail'), [prompt]).slice(0, 2), ['Stopped', 'fail']);
  assert.deepStrictEqual(asked(step('Watching', 'others', 'idle'), [prompt], 'review').slice(0, 2), ['Watching', 'idle']);
  assert.deepStrictEqual(asked(step('Working', 'agent', 'work'), [claude('PROJ-1-2', 'idle')]).slice(0, 2), ['Working', 'work']);
  assert.strictEqual(u.lift(step('Watching', 'others', 'idle', 'x'), u.summary(it(step('Watching', 'others', 'idle'), [claude('rv-2', 'working')]), { now: NOW })).next, 'rv-2 is working');
});

test('a terminal tab is named by what it is, never by its id; a given name comes first', () => {
  const cases = [
    [{ name: 'PROJ-12-claude', kind: 'claude', role: 'ticket' }, 'Agent'],
    [{ name: 'PROJ-12-2', kind: 'claude', role: 'ticket' }, 'Agent 2'],
    [{ name: 'review-proj-20-1', kind: 'claude', role: 'adhoc' }, 'Reviewer'],
    [{ name: 'api-claude-3', kind: 'claude', role: 'adhoc' }, 'claude 3'],
    [{ name: 'PROJ-12-sh-1', kind: 'shell' }, 'zsh'],
    [{ name: 'PROJ-12-sh-2', kind: 'shell' }, 'zsh 2'],
    [{ name: 'PROJ-12-codex-2', kind: 'codex' }, 'codex 2'],
    [{ tmux: { session: 'PROJ-12-1', kind: 'claude', role: 'ticket' } }, 'Agent'],
  ];
  for (const [s, want] of cases) assert.strictEqual(u.tabLabel(s, { shell: 'zsh' }), want, JSON.stringify(s));
  const names = u.rename({}, 'PROJ-12-sh-2', '  logs  ');
  assert.deepStrictEqual(names, { 'PROJ-12-sh-2': 'logs' });
  assert.strictEqual(u.tabLabel({ name: 'PROJ-12-sh-2', kind: 'shell' }, { names, shell: 'zsh' }), 'logs');
  assert.deepStrictEqual(u.rename(names, 'PROJ-12-sh-2', ' '), {}, 'an empty name takes the given one back');
  assert.deepStrictEqual(u.keptNames({ a: 'x', b: 3, '': 'y', c: '  ' }), { a: 'x' });
  assert.strictEqual(u.rename({}, 'a', 'x'.repeat(90)).a.length, u.NAME_MAX);
});

test('closing a terminal asks only while something runs in it', () => {
  const cases = [
    [{ kind: 'shell', command: 'zsh' }, true], [{ kind: 'shell', command: '-bash' }, true], [{ kind: 'shell', command: '/opt/bin/nu' }, false],
    [{ kind: 'shell', command: 'vim' }, false], [{ kind: 'shell', command: '' }, false], [{ kind: 'claude', command: 'node' }, false], [{ kind: 'claude', command: 'node', dead: true }, true],
  ];
  const LOGIN = '/bin/bash';
  for (const [sess, want] of cases) assert.strictEqual(u.endsAtOnce(sess, LOGIN), want, JSON.stringify(sess));
  assert.strictEqual(u.endsAtOnce({ kind: 'shell', command: 'nu' }, '/opt/bin/nu'), true, 'the login shell of the profile counts');
});

test('lift: a step raised by background work alone (a turn that left a shell or helpers running) says so, one raised by a session at work does not (bg-hold-approve)', () => {
  const it = (st, sessions) => ({ path: '/w/t', key: 'PROJ-1', kind: 'ticket', agents: sessions, asks: [], step: st });
  const lifted = sessions => { const st = step('Idle', 'none', 'idle'), out = u.lift(st, u.summary(it(st, sessions), { now: NOW })); return [out.word, out.tone, !!out.background]; };
  const bg = detail => ({ ...claude('PROJ-1-claude', 'idle'), detail });
  assert.deepStrictEqual(lifted([bg('background: 2 teammates')]), ['Working', 'work', true]);
  assert.deepStrictEqual(lifted([bg('background shell')]), ['Working', 'work', true]);
  assert.deepStrictEqual(lifted([bg('background: 2 teammates'), claude('PROJ-1-2', 'working')]), ['Working', 'work', false]);
  assert.deepStrictEqual(lifted([claude('PROJ-1-2', 'working')]), ['Working', 'work', false]);
});

test('endHold: ending as one hold (End several, a tab\'s ×), its words by the one or how many, what stops, and its one request', () => {
  const commit = names => ({ method: 'POST', url: '/api/sessions/end', body: { names } });
  const cases = [
    { name: 'several idle', picked: [{ name: 'api-sh-1', label: 'sh 1' }, { name: 'api-sh-2', label: 'sh 2' }, { name: 'api-sh-3', label: 'sh 3' }], want: {
      key: '', place: null, text: 'Ending 3 terminals', done: 'Ended 3 terminals', failed: 'Not all ended', also: 'their programs stop', undone: 'they keep running', commit: commit(['api-sh-1', 'api-sh-2', 'api-sh-3']) } },
    { name: 'one, by its label', picked: [{ name: 'api-sh-2', label: 'sh 2' }], want: {
      key: '', place: null, text: 'Ending sh 2', done: 'Ended sh 2', failed: 'Not ended', also: 'its programs stop', undone: 'sh 2 keeps running', commit: commit(['api-sh-2']) } },
    { name: 'one at work (a tab\'s ×)', picked: [{ name: 'PROJ-5-1', label: 'Agent', busy: true }], want: {
      key: '', place: null, text: 'Ending Agent', done: 'Ended Agent', failed: 'Not ended', also: 'Agent stops mid-step', undone: 'Agent keeps running', commit: commit(['PROJ-5-1']) } },
    { name: 'one of several at work, named', picked: [{ name: 'api-sh-1', label: 'sh 1' }, { name: 'PROJ-5-1', label: 'claude', busy: true }], want: {
      key: '', place: null, text: 'Ending 2 terminals', done: 'Ended 2 terminals', failed: 'Not all ended', also: 'claude stops mid-step', undone: 'they keep running', commit: commit(['api-sh-1', 'PROJ-5-1']) } },
    { name: 'two at work, counted', picked: [{ name: 'PROJ-5-1', label: 'claude', busy: true }, { name: 'PROJ-5-2', label: 'claude 2', busy: true }], want: {
      key: '', place: null, text: 'Ending 2 terminals', done: 'Ended 2 terminals', failed: 'Not all ended', also: '2 stop mid-step', undone: 'they keep running', commit: commit(['PROJ-5-1', 'PROJ-5-2']) } },
    { name: 'in a ticket\'s workspace: its key and place', picked: [{ name: 'api-sh-1', label: 'sh 1' }], where: { key: 'PROJ-5', path: '/spaces/PROJ-5' }, want: {
      key: 'PROJ-5', place: { view: 'terminal', ref: '/spaces/PROJ-5' }, text: 'Ending sh 1', done: 'Ended sh 1', failed: 'Not ended', also: 'its programs stop', undone: 'sh 1 keeps running', commit: commit(['api-sh-1']) } },
    { name: 'in a no-ticket workspace: its place alone', picked: [{ name: 'api-sh-1', label: 'sh 1' }], where: { key: null, path: '/spaces/acme' }, want: {
      key: '', place: { view: 'terminal', ref: '/spaces/acme' }, text: 'Ending sh 1', done: 'Ended sh 1', failed: 'Not ended', also: 'its programs stop', undone: 'sh 1 keeps running', commit: commit(['api-sh-1']) } },
  ];
  for (const c of cases) assert.deepStrictEqual(u.endHold(c.picked, c.where), c.want, c.name);
});
