// Tests for the ⌘K palette's work (web/palette-work.js): the Board's tickets, its To Do lane's issues
// and its epics' children as rows, what Enter, ⌘Enter and Tab do on each (the Board's card menus as
// rows, their writes as the Board tags them, Move to's lanes, the PRs, Pull In Latest Main…, Submit
// Review…, Copy Key), the search of Jira (a key or words after a pause, a link at once, the All scope's rules,
// its failures), the asks (here, in a new chat, about the code), the hand-offs to the agent where the
// palette opened (the Board's, Today's, a workspace's) and their messages, the Board's commands and chips, the empty state's This ticket and Waiting for
// you, and the recents made rows again. Loaded with palette.js and palettecmds.js on stubs of CB, of
// fetch and of the Board's data, with the example profile (test/fixtures/profile.json). The dialog
// and its keys are tested in headless Chrome (test/browser/palettework.html). Run with: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8');
const P = require('../web/profile.js');
const ON = JSON.parse(read('test', 'fixtures', 'profile.json'));
const OFF = JSON.parse(read('test', 'fixtures', 'profile-off.json'));

const calls = [];
const call = name => (...args) => { calls.push([name, ...args]); };
const named = name => calls.filter(c => c[0] === name);
globalThis.window = globalThis;
globalThis.document = { querySelector: () => null, getElementById: () => null };
globalThis.paletteutil = require('../web/paletteutil.js');
globalThis.wbprofile = P;
globalThis.dashutil = require('../web/dashutil.js');
globalThis.themes = require('../web/theme.js');
globalThis.actionutil = require('../web/editoractions.js');
const mem = new Map();
globalThis.store = { get: (k, d) => (mem.has(k) ? mem.get(k) : d), set: (k, v) => mem.set(k, v) };
globalThis.openHelp = call('openHelp');
globalThis.focusMain = call('focusMain');
globalThis.toast = call('toast');
window.open = call('window.open');

// The Board's data, as GET /api/dashboard answers it: PROJ-123 with its workspace, a session at its
// turn and a PR; PROJ-124 with neither; PROJ-129 whose live session makes its workspace; a To Do issue
// and an epic's child that is someone else's.
const ago = min => new Date(Date.now() - min * 60000).toISOString();
const SPACE = '/home/you/code/spaces/PROJ-123';
const PR = 'https://github.com/acme/api/pull/12';
const ticket = (key, title, status, extra = {}) => ({ key, title, status, jira: { status: 'In Progress' }, jiraUrl: 'https://example.atlassian.net/browse/' + key, repos: [], sessions: [], flags: [], space: { exists: false, path: '' }, ...extra });
const DATA = {
  tickets: [
    ticket('PROJ-123', 'Retry the upload worker', 'implementing', { space: { exists: true, path: SPACE }, local: { space: true, worktrees: [], branches: [] },
      sessions: [{ id: 's1', agent: 'claude', state: 'idle', detail: 'your turn', since: ago(4), tmux: { session: 'claude-PROJ-123' } }],
      repos: [{ name: 'api', pr: { url: PR, number: 12, state: 'OPEN', ci: 'green' } }] }),
    ticket('PROJ-124', 'Export as CSV', 'research'),
    ticket('PROJ-129', 'Flaky worker test', 'in-review', { space: { exists: false, path: '/home/you/code/spaces/PROJ-129' }, sessions: [{ id: 's9', agent: 'claude', state: 'working', tmux: { session: 'claude-PROJ-129' } }] }),
  ],
  todo: { ok: true, issues: [{ key: 'PROJ-200', summary: 'Bulk export of the audit log', type: 'Story', status: 'To Do', category: 'new', url: 'https://example.atlassian.net/browse/PROJ-200' }] },
  epics: [{ key: 'PROJ-7', summary: 'Exports', children: [{ key: 'PROJ-201', summary: 'Export the invoices', status: 'To Do', mine: false, assignee: 'Alex Doe', onBoard: false }] }],
  sessions: [],
  devEnv: { lock: { ticket: 'PROJ-123' } },
};
let data = DATA;
let filters = { states: [], stage: '', query: '' };
// mi is the Board's menu item markup (dashboard.js's mi)
const mi = (icon, label, sub = '') => `<span class="mcheck">${icon}</span><span>${label}</span>${sub ? `<span class="msub">${sub}</span>` : ''}`;
const MENUS = {
  't:PROJ-123': [
    { html: mi('', 'Details…', 'Space'), action: call('menu.details') }, 'sep',
    { html: mi('', 'Open Workspace', '~/code/spaces/PROJ-123'), action: call('menu.open') },
    { html: mi('', 'Move to', '▸'), items: () => [
      { html: mi('✓', 'Implementing'), write: ['ledger', 'Jira'], action: call('menu.move implementing') },
      { html: mi('', 'In Review'), write: ['ledger', 'Jira'], action: call('menu.move in-review') },
      { html: mi('', 'Ready to Ship…'), action: call('menu.move merged') }],
    action: () => { throw new Error('the submenu\'s action draws at the Board\'s menu'); } },
    { html: mi('', 'Clean Up…'), action: call('menu.clean') }, 'sep',
    { html: mi('', 'Open in Jira'), action: call('menu.jira') },
    { html: mi('', 'Copy Ticket', 'Markdown'), action: call('menu.copy') },
  ],
  'j:PROJ-200': [{ html: mi('', 'Details…', 'Space'), action: call('menu.details 200') }, { html: mi('', 'Track on board'), write: ['ledger'], action: call('menu.track') },
    { html: mi('', 'Start Session…'), action: call('menu.start') }, 'sep', { html: mi('', 'Copy Key'), action: call('menu.key') }],
};
const PRS = [{ url: PR, ref: 'api#12', draft: true }];
const handlers = {};
globalThis.CB = {
  chords: [], help: [], on(n, fn) { (handlers[n] = handlers[n] || []).push(fn); }, emit() {},
  ws: { showDashboard: call('ws.showDashboard'), open: call('ws.open'), openTicket: call('ws.openTicket'), active: () => null, list: () => [], askSpace: () => null, isTask: p => /\/task-[^/]+$/.test(p) },
  dash: {
    data: () => data, setView: call('dash.setView'), view: () => 'board', visible: () => false, details: call('dash.details'), attach: call('dash.attach'), attachSession: call('dash.attachSession'),
    cardMenu: id => MENUS[id] || [], refreshNow: call('dash.refreshNow'), refreshTip: () => 'Pull the Jira issues of To Do, then PR state', cleanup: call('dash.cleanup'),
    newTicketSession: call('dash.newTicketSession'), filter: call('dash.filter'), stage: call('dash.stage'), showAll: call('dash.showAll'), filters: () => filters,
    issueMenu: hit => [{ html: mi('', 'Assign to me', hit.assignee || 'unassigned'), write: ['Jira'], action: call('hit.assign ' + hit.key) }, { html: mi('', 'Start…'), action: call('hit.start ' + hit.key) }],
  },
  agent: { ask: async (t, o) => { calls.push(['agent.ask', t, ...(o ? [o] : [])]); return true; }, newChat: o => { calls.push(['agent.newChat', o]); return Promise.resolve(true); }, brief: call('agent.brief'), open: call('agent.open') },
  askSpace: { ask: call('askSpace.ask'), openPR: call('askSpace.openPR') },
  prs: { list: () => PRS, ready: call('prs.ready'), send: call('prs.send'), feedback: call('prs.feedback') },
  pullMain: { applies: () => true, open: call('pullMain.open') },
  reviewMode: { submit: call('reviewMode.submit') },
  reviews: { available: () => true },
  actions: { copyText: call('copy') },
  queue: { release: call('queue.release') },
  views: { show: call('views.show') },
  rp: { show: call('rp.show'), hide: call('rp.hide'), visible: () => true, maximized: () => false, maximize: call('rp.maximize'), active: () => 'terminal', place: () => 'editor', ticket: () => '' },
  rpTabs: { plan: { offered: () => true } },
  term: { open: call('term.open'), shown: () => null },
  theme: { current: () => 'material-darker', set: call('theme.set') },
};
// fetch answers GET /api/jira/search from JIRA: {status, body} by query, recording each ask
const JIRA = {};
const asked = [];
globalThis.fetch = async (url, opts = {}) => {
  const q = new URL(url, 'http://wb').searchParams.get('q');
  asked.push(q);
  if (opts.signal && opts.signal.aborted) throw new DOMException('aborted', 'AbortError');
  const a = JIRA[q] || { status: 200, body: { issues: [] } };
  return { status: a.status, ok: a.status < 300, statusText: '', text: async () => (typeof a.body === 'string' ? a.body : JSON.stringify(a.body)) };
};
P.set(ON);
vm.runInThisContext(read('web', 'palette.js'), { filename: 'palette.js' });
vm.runInThisContext(read('web', 'palettecmds.js'), { filename: 'palettecmds.js' });
vm.runInThisContext(read('web', 'palette-work.js'), { filename: 'palette-work.js' });
const pal = CB.palette;
pal.work.WAITS.scope = 5;
pal.work.WAITS.all = 5;

const ctx = (origin, extra = {}) => ({ origin, mac: false, editor: null, terminal: null, place: origin === 'board' || origin === 'today' ? 'board' : 'editor', view: '', dashboard: false, workspace: null, ticket: '', opener: null, ...extra });
const BOARD = ctx('board', { dashboard: true, view: 'board' });
const TODAY = ctx('today', { dashboard: true, view: 'today' });
const EDITOR = ctx('editor', { ticket: 'PROJ-123', workspace: { path: SPACE, pid: 'proj-123', key: 'PROJ-123' } });
const provider = id => pal.providers().find(p => p.id === id);
const parse = (scope, text) => paletteutil.parse(scope + text);
const rowsOf = (id, scope, text, c = BOARD, signal = new AbortController().signal) => provider(id).rows(text, c, signal, parse(scope, text));
const byId = (rows, id) => rows.find(r => r.id === id);
const byTitle = (rows, title) => rows.find(r => r.title === title);
const command = id => pal.commands().find(c => c.id === id);
const flush = () => new Promise(r => setTimeout(r, 0));

test.beforeEach(() => { calls.length = 0; asked.length = 0; data = DATA; filters = { states: [], stage: '', query: '' }; P.set(ON); });
test.afterEach(() => P.reset());

test('the providers and commands register as the palette documents them, and no row of a search writes on Enter or ⌘Enter', () => {
  assert.deepStrictEqual(['work.tickets', 'work.jira', 'work.ask', 'work.chips'].map(id => { const p = provider(id); return [p.section, p.scope]; }),
    [['Tickets', '#'], ['Jira', '#'], ['Ask', '?'], ['Commands', '>']]);
  const app = fs.readdirSync(path.join(root, 'web')).filter(f => /\.(js|html)$/.test(f) && !/^palette/.test(f)).map(f => read('web', f)).join('\n');
  for (const id of ['board.refresh', 'board.cleanup', 'board.new', 'board.ask', 'board.jiraIssue', 'devenv.release', 'agent.ask', 'agent.newChat', 'agent.brief', 'agent.overseer', 'prs.send', 'prs.ready']) {
    const c = command(id), r = pal.row(id, EDITOR);
    assert.ok(c && r.title, id);
    if (c.effect === 'dialog') assert.match(r.title, /…$/, id);
    if (c.effect === 'write') assert.ok(c.writes.length && r.subtitle, id);
    if (c.keys) assert.ok(app.includes(`'${c.keys}'`), `${id} shows ${c.keys}, which the app has`);
  }
  for (const r of [...rowsOf('work.tickets', '#', ''), ...rowsOf('work.ask', '?', 'how')]) {
    assert.notStrictEqual(r.effect, 'write', r.id);
    assert.ok(!r.alt || r.alt.effect !== 'write', r.id);
  }
});

test('the Board\'s tickets, its To Do issues and its epics\' children are rows, each matched by key, words, sessions and PRs', () => {
  const rows = rowsOf('work.tickets', '#', '');
  assert.deepStrictEqual(rows.map(r => r.id), ['t:PROJ-123', 't:PROJ-124', 't:PROJ-129', 'j:PROJ-200', 'j:PROJ-201']);
  const t = byId(rows, 't:PROJ-123');
  assert.deepStrictEqual([t.title, t.subtitle, t.key, t.crumb, t.verb], ['PROJ-123  Retry the upload worker', 'Implementing · your turn · workspace', 'PROJ-123', 'PROJ-123', 'Open Workspace']);
  assert.ok(t.keywords.includes('claude-PROJ-123') && t.keywords.includes('api#12'), t.keywords.join());
  assert.strictEqual(byId(rows, 'j:PROJ-200').subtitle, 'To Do · Story', 'a status that is its lane\'s name is said once');
  assert.strictEqual(byId(rows, 'j:PROJ-201').subtitle, 'child of PROJ-7 · To Do · Alex Doe');
  const ranked = paletteutil.rank(rows.map(row => ({ row })), 'api#12');
  assert.strictEqual(ranked[0].row.id, 't:PROJ-123', 'a PR ref finds its ticket');
  const mine = rowsOf('work.tickets', '#', '', EDITOR);
  assert.deepStrictEqual([byId(mine, 't:PROJ-123').context, byId(mine, 't:PROJ-123').here, byId(mine, 't:PROJ-124').context], [150, true, 0], 'its own workspace\'s ticket is where the palette opened, lifted');
  assert.deepStrictEqual([byId(rows, 't:PROJ-123').context, byId(rows, 't:PROJ-129').context, byId(rows, 't:PROJ-124').context], [60, 30, 0], 'elsewhere, a ticket waiting for you before one at work before the rest');
  data = null;
  assert.deepStrictEqual(rowsOf('work.tickets', '#', 'proj').map(r => [r.id, r.kind]), [['loading:work.tickets', 'loading']], 'before the Board\'s first poll');
});

test('Enter on a ticket shows its workspace, or a tab waiting for it, else its details on the Board; ⌘Enter its details', () => {
  const rows = rowsOf('work.tickets', '#', '');
  byId(rows, 't:PROJ-123').run();
  byId(rows, 't:PROJ-129').run();
  byId(rows, 't:PROJ-124').run();
  assert.deepStrictEqual(calls, [['ws.open', SPACE, { activate: true }], ['ws.openTicket', 'PROJ-129', '/home/you/code/spaces/PROJ-129'],
    ['ws.showDashboard'], ['dash.setView', 'board'], ['dash.details', 'PROJ-124']], 'never a start');
  calls.length = 0;
  assert.deepStrictEqual([byId(rows, 't:PROJ-124').alt.title, byId(rows, 't:PROJ-124').verb], ['Open in Jira', 'Details'], 'with no workspace to show, ⌘Enter opens its issue');
  byId(rows, 't:PROJ-123').alt.run();
  byId(rows, 'j:PROJ-200').run();
  byId(rows, 'j:PROJ-200').alt.run();
  assert.deepStrictEqual(calls, [['ws.showDashboard'], ['dash.setView', 'board'], ['dash.details', 'PROJ-123'], ['ws.showDashboard'], ['dash.setView', 'board'], ['dash.details', 'PROJ-200'],
    ['window.open', 'https://example.atlassian.net/browse/PROJ-200', '_blank', 'noopener']]);
});

test('a ticket\'s actions: its card\'s menu with the Board\'s writes, Move to\'s lanes, its PRs, Pull In Latest Main…, Submit Review…, Copy Key and the agent\'s asks', () => {
  const acts = byId(rowsOf('work.tickets', '#', ''), 't:PROJ-123').actions(EDITOR);
  assert.deepStrictEqual(acts.map(r => [r.title, r.effect || 'read']), [['Details…', 'dialog'], ['Open Workspace', 'read'], ['Move to', 'read'], ['Clean Up…', 'dialog'], ['Open in Jira', 'read'], ['Copy Ticket', 'read'],
    ['PRs', 'read'], ['Pull In Latest Main…', 'dialog'], ['Submit Review…', 'dialog'], ['Copy Key', 'read'], ['Ask the Agent about PROJ-123…', 'read'], ['Comment in Jira…', 'read'], ['Transition in Jira', 'read']]);
  const move = byTitle(acts, 'Move to');
  assert.strictEqual(move.subtitle, '', 'its ▸ is the row\'s ›');
  const lanes = move.choices(EDITOR);
  assert.deepStrictEqual(lanes.map(r => [r.title, r.effect || 'read', r.off || '', typeof r.run]), [['Implementing', 'read', 'It is there now', 'undefined'], ['In Review', 'write', '', 'function'], ['Ready to Ship…', 'dialog', '', 'function']]);
  assert.deepStrictEqual(lanes[1].writes, ['ledger', 'Jira']);
  lanes[1].run();
  byTitle(acts, 'Pull In Latest Main…').run();
  byTitle(acts, 'Submit Review…').run();
  byTitle(acts, 'Copy Key').run();
  assert.deepStrictEqual(calls, [['menu.move in-review'], ['pullMain.open', SPACE], ['reviewMode.submit', SPACE], ['copy', 'PROJ-123', 'the key PROJ-123']]);
  const prs = byTitle(acts, 'PRs').choices(EDITOR);
  assert.deepStrictEqual(prs.map(r => [r.id, r.title, r.subtitle, r.verb, r.alt.title]), [['pr:' + PR, 'acme/api#12', 'open · CI green', 'Open on GitHub', 'Open PR Workspace…']]);
  calls.length = 0;
  prs[0].run();
  prs[0].alt.run();
  assert.deepStrictEqual(calls, [['window.open', PR, '_blank', 'noopener'], ['askSpace.openPR', PR]]);
  const prActs = prs[0].actions(EDITOR);
  assert.deepStrictEqual(prActs.map(r => r.title), ['Open PR Workspace…', 'Open on GitHub', 'Copy Link', 'Get PR Feedback', 'Ready for Review…', 'Send PR Feedback to the Agent…', 'Ask the Agent about acme/api#12…', 'Comment on the PR…'],
    'in its workspace, the PRs tab\'s own');
  assert.deepStrictEqual(prs[0].actions(BOARD).map(r => r.title), ['Open PR Workspace…', 'Open on GitHub', 'Copy Link', 'Ask the Agent about acme/api#12…', 'Comment on the PR…'], 'over the Board, not');
  calls.length = 0;
  byTitle(prActs, 'Ready for Review…').run();
  byTitle(prActs, 'Send PR Feedback to the Agent…').run();
  assert.deepStrictEqual(calls, [['rp.show', 'prs', 'api'], ['prs.ready', PR], ['prs.send']]);
});

test('the hand-offs go to the agent where the palette opened, which proposes cards: a workspace\'s beside it, the Board\'s or Today\'s, each shown first, else the Board\'s', async () => {
  const CARDS = { cards: true };
  const acts = byId(rowsOf('work.tickets', '#', ''), 't:PROJ-123').actions(EDITOR);
  const comment = byTitle(acts, 'Comment in Jira…');
  assert.deepStrictEqual([comment.arg.verb, comment.arg.says, byTitle(acts, 'Ask the Agent about PROJ-123…').subtitle],
    ['Hand to the Agent', 'Enter hands it to the agent beside PROJ-123\'s workspace: it drafts it as a card, which writes to Jira only when you press its Apply.',
      'The agent beside PROJ-123\'s workspace, which reads Jira, the ledger and GitHub']);
  await comment.run(EDITOR, 'The retry backs off now');
  assert.deepStrictEqual(calls, [['agent.ask', 'Comment on PROJ-123 in Jira:\n\nThe retry backs off now', CARDS], ['toast', 'Asked the agent: its card writes to Jira once you press Apply', 5000]],
    'beside its workspace, in that workspace\'s Agent tab, the workspace left shown');
  calls.length = 0;
  const fromBoard = byTitle(byId(rowsOf('work.tickets', '#', ''), 't:PROJ-123').actions(BOARD), 'Comment in Jira…');
  assert.match(fromBoard.arg.says, /^Enter hands it to the agent beside the Board: /);
  await fromBoard.run(BOARD, 'Backs off');
  const TODAY_ACTS = byId(rowsOf('work.tickets', '#', ''), 't:PROJ-123').actions(TODAY);
  await byTitle(TODAY_ACTS, 'Comment in Jira…').run(TODAY, 'Backs off');
  const TASK = ctx('editor', { workspace: { path: '/home/you/code/spaces/task-invoice-csv', pid: 'task-invoice-csv', key: null } });
  await byTitle(byId(rowsOf('work.tickets', '#', ''), 't:PROJ-123').actions(TASK), 'Comment in Jira…').run(TASK, 'Backs off');
  const PENDING = ctx('editor', { workspace: { path: '/home/you/code/spaces/PROJ-129', pid: null, key: 'PROJ-129' } });
  await byTitle(byId(rowsOf('work.tickets', '#', ''), 't:PROJ-123').actions(PENDING), 'Comment in Jira…').run(PENDING, 'Backs off');
  const msg = 'Comment on PROJ-123 in Jira:\n\nBacks off';
  assert.deepStrictEqual(calls.filter(c => c[0] !== 'toast'), [['ws.showDashboard'], ['dash.setView', 'board'], ['agent.ask', msg, CARDS],
    ['ws.showDashboard'], ['dash.setView', 'today'], ['agent.ask', msg, CARDS],
    ['ws.showDashboard'], ['dash.setView', 'board'], ['agent.ask', msg, CARDS],
    ['ws.showDashboard'], ['dash.setView', 'board'], ['agent.ask', msg, CARDS]],
    'the Board\'s and Today\'s, the Dashboard shown on that view; a task space\'s, whose agent proposes no card, and a workspace that is no project yet, the Board\'s');
  assert.deepStrictEqual([pal.work.handoffScope(BOARD).words, pal.work.handoffScope(TODAY).words, pal.work.handoffScope(EDITOR).words, pal.work.handoffScope(TASK).words],
    ['the Board', 'Today', 'PROJ-123\'s workspace', 'the Board']);
  calls.length = 0;
  const statuses = byTitle(acts, 'Transition in Jira').choices(EDITOR);
  assert.deepStrictEqual(statuses.map(r => r.title), ['To Do', 'In Progress', 'In Review', 'Ready to Ship', 'Released', 'Another Status…'], 'the workflow\'s statuses, then any');
  assert.deepStrictEqual([statuses[1].checked, statuses[1].off, typeof statuses[1].run], [true, 'It is there now', 'undefined'], 'its status now refused');
  await statuses[2].run(EDITOR);
  await byTitle(statuses, 'Another Status…').run(EDITOR, 'Blocked');
  await byTitle(acts, 'Ask the Agent about PROJ-123…').run(EDITOR, 'why did CI fail?');
  const prActs = byTitle(acts, 'PRs').choices(EDITOR)[0].actions(EDITOR);
  await byTitle(prActs, 'Comment on the PR…').run(EDITOR, 'Rebased on main');
  await command('board.jiraIssue').run(EDITOR, 'Export the audit log as CSV');
  assert.deepStrictEqual(named('agent.ask').map(c => c[1]), ['In Jira, move PROJ-123 to “In Review”.', 'In Jira, move PROJ-123 to “Blocked”.', 'About PROJ-123: why did CI fail?',
    'Comment on acme/api#12:\n\nRebased on main', 'Create a Jira issue: Export the audit log as CSV']);
  assert.ok(named('agent.ask').every(c => c[2] && c[2].cards), 'each a question whose answer may be a card');
  assert.deepStrictEqual(calls.filter(c => c[0] === 'ws.showDashboard'), [], 'all in the workspace\'s Agent tab');
  assert.ok(named('toast').some(t => t[1] === 'Asked the agent: its card writes to GitHub once you press Apply'));
  assert.deepStrictEqual([pal.row('board.jiraIssue', EDITOR).subtitle, pal.row('board.jiraIssue', BOARD).subtitle],
    ['via the agent beside PROJ-123\'s workspace, as a card you apply', 'via the agent beside the Board, as a card you apply']);
  P.set(OFF);
  assert.deepStrictEqual(byId(rowsOf('work.tickets', '#', ''), 't:PROJ-123').actions(EDITOR).filter(r => ['Comment in Jira…', 'Transition in Jira'].includes(r.title)).map(r => r.title), [], 'no Jira hand-off with Jira off');
});

test('from a workspace, a hand-off about another ticket\'s PR goes to the Board\'s agent, as the workspace\'s cards write to its own repos alone; its Jira hand-offs stay in the workspace', async () => {
  const CARDS = { cards: true };
  const WORKER_PR = 'https://github.com/acme/worker/pull/7';
  data = { ...DATA, tickets: DATA.tickets.map(t => (t.key === 'PROJ-124' ? { ...t, repos: [{ name: 'worker', pr: { url: WORKER_PR, number: 7, state: 'OPEN', ci: 'green' } }] } : t)) };
  const acts = byId(rowsOf('work.tickets', '#', ''), 't:PROJ-124').actions(EDITOR);
  const pr = byTitle(acts, 'PRs').choices(EDITOR)[0];
  assert.strictEqual(pr.title, 'acme/worker#7');
  const prActs = pr.actions(EDITOR);
  const comment = byTitle(prActs, 'Comment on the PR…'), ask = byTitle(prActs, 'Ask the Agent about acme/worker#7…');
  assert.deepStrictEqual([comment.arg.says, ask.subtitle, ask.arg.says],
    ['Enter hands it to the agent beside the Board: it drafts it as a card, which writes to GitHub only when you press its Apply.', 'The agent beside the Board',
      'Enter asks the agent beside the Board: it answers, and proposes what to change as cards you apply.'], 'the rows name the agent they go to');
  calls.length = 0;
  await comment.run(EDITOR, 'Rebased on main');
  await ask.run(EDITOR, 'why is CI red?');
  assert.deepStrictEqual(calls.filter(c => c[0] !== 'toast'), [['ws.showDashboard'], ['dash.setView', 'board'], ['agent.ask', 'Comment on acme/worker#7:\n\nRebased on main', CARDS],
    ['ws.showDashboard'], ['dash.setView', 'board'], ['agent.ask', 'About acme/worker#7: why is CI red?', CARDS]], 'the Board shown first, its agent asked, whose card applies');
  calls.length = 0;
  await byTitle(byTitle(acts, 'PRs').choices(TODAY)[0].actions(TODAY), 'Comment on the PR…').run(TODAY, 'Rebased on main');
  assert.deepStrictEqual(calls.filter(c => c[0] !== 'toast'), [['ws.showDashboard'], ['dash.setView', 'today'], ['agent.ask', 'Comment on acme/worker#7:\n\nRebased on main', CARDS]], 'over Today, Today\'s agent');
  calls.length = 0;
  await byTitle(acts, 'Comment in Jira…').run(EDITOR, 'Blocked on PROJ-123');
  assert.deepStrictEqual(calls.filter(c => c[0] !== 'toast'), [['agent.ask', 'Comment on PROJ-124 in Jira:\n\nBlocked on PROJ-123', CARDS]],
    'a workspace\'s Jira cards write to any issue: in the workspace\'s Agent tab, the workspace left shown');
  calls.length = 0;
  await byTitle(byTitle(byId(rowsOf('work.tickets', '#', ''), 't:PROJ-123').actions(EDITOR), 'PRs').choices(EDITOR)[0].actions(EDITOR), 'Comment on the PR…').run(EDITOR, 'Rebased');
  assert.deepStrictEqual(calls.filter(c => c[0] !== 'toast'), [['agent.ask', 'Comment on acme/api#12:\n\nRebased', CARDS]], 'the workspace\'s own PR: its own agent');
});

test('a To Do issue\'s actions are its card\'s menu, its Copy Key once, and the agent\'s asks; a hit\'s are the Board\'s issueMenu', () => {
  const acts = byId(rowsOf('work.tickets', '#', ''), 'j:PROJ-200').actions(BOARD);
  assert.deepStrictEqual(acts.map(r => [r.title, r.effect || 'read']), [['Details…', 'dialog'], ['Track on board', 'write'], ['Start Session…', 'dialog'], ['Copy Key', 'read'],
    ['Ask the Agent about PROJ-200…', 'read'], ['Comment in Jira…', 'read'], ['Transition in Jira', 'read']]);
});

test('Jira: a key the Board has no card of is searched once the typing stopped and listed; one it has is not searched', async () => {
  JIRA['PROJ-300'] = { status: 200, body: { issues: [{ key: 'PROJ-300', summary: 'Two-factor reset', status: 'In Progress', type: 'Bug', assignee: 'Alex Doe', mine: false, url: 'https://example.atlassian.net/browse/PROJ-300' }] } };
  assert.deepStrictEqual(rowsOf('work.jira', '', 'PROJ-123'), [], 'the Tickets section has it');
  const rows = await rowsOf('work.jira', '', 'proj-300');
  assert.deepStrictEqual(asked, ['PROJ-300']);
  const hit = rows[0];
  assert.deepStrictEqual([hit.id, hit.title, hit.subtitle, hit.verb, hit.alt.title], ['j:PROJ-300', 'PROJ-300  Two-factor reset', 'In Progress · Alex Doe · Bug', 'Details', 'Open in Jira']);
  const acts = hit.actions(BOARD);
  assert.deepStrictEqual(acts.map(r => [r.title, r.effect || 'read']), [['Assign to me', 'write'], ['Start…', 'dialog'], ['Copy Key', 'read'], ['Ask the Agent about PROJ-300…', 'read'], ['Comment in Jira…', 'read'], ['Transition in Jira', 'read']]);
  acts[0].run();
  assert.deepStrictEqual(named('hit.assign PROJ-300').length, 1);
});

test('Jira: words wait for the typing to stop and a superseded ask never fetches; the All scope searches only words no card matches', async () => {
  JIRA['audit log'] = { status: 200, body: { issues: [{ key: 'PROJ-200', summary: 'Bulk export of the audit log' }, { key: 'PROJ-301', summary: 'Audit log retention', url: 'https://example.atlassian.net/browse/PROJ-301' }] } };
  const gone = new AbortController();
  const first = rowsOf('work.jira', '#', 'audit', BOARD, gone.signal);
  gone.abort();
  await assert.rejects(first, { name: 'AbortError' });
  assert.deepStrictEqual(asked, [], 'aborted before it asked');
  const rows = await rowsOf('work.jira', '#', 'audit log');
  assert.deepStrictEqual(rows.map(r => r.id), ['j:PROJ-200', 'j:PROJ-301'], 'an issue the Board shows is its Board row, its actions its card\'s');
  assert.strictEqual(rows[0].subtitle, 'To Do · Story');
  assert.deepStrictEqual(rowsOf('work.jira', '', 'au'), [], 'the All scope: three characters at least');
  assert.deepStrictEqual(rowsOf('work.jira', '', 'refr'), [], 'the All scope: not for a command typed for');
  const offer = rowsOf('work.jira', '', 'export');
  assert.deepStrictEqual(offer.map(r => [r.id, r.kind, r.scope, r.title]), [['jira:search', 'more', '#', 'Search Jira for “export”']], 'a card matches: offered, not searched');
  assert.deepStrictEqual(asked, ['audit log']);
  P.set(OFF);
  assert.deepStrictEqual(rowsOf('work.jira', '#', 'audit log'), [], 'Jira off');
});

test('Jira: a key waits for the typing to stop as words do, one search per pause, and only an issue\'s link is searched at once; a path or a file name in the All scope is not words', async () => {
  for (const k of ['proj-4', 'proj-45', 'proj-456']) {
    const typing = new AbortController();
    const r = rowsOf('work.jira', '', k, BOARD, typing.signal);
    typing.abort();
    await assert.rejects(r, { name: 'AbortError' });
  }
  for (const k of ['#proj-4', '#proj-45']) {
    const typing = new AbortController();
    const r = rowsOf('work.jira', '#', k.slice(1), BOARD, typing.signal);
    typing.abort();
    await assert.rejects(r, { name: 'AbortError' });
  }
  assert.deepStrictEqual(asked, [], 'each key superseded before the typing stopped asked nothing');
  await rowsOf('work.jira', '', 'proj-4567');
  assert.deepStrictEqual(asked, ['PROJ-4567']);
  asked.length = 0;
  const link = rowsOf('work.jira', '', 'https://example.atlassian.net/browse/PROJ-4568');
  const key = rowsOf('work.jira', '', 'proj-4569');
  await Promise.resolve();
  await Promise.resolve();
  assert.deepStrictEqual(asked, ['PROJ-4568'], 'the link asked before the key\'s wait ended');
  await Promise.all([link, key]);
  assert.deepStrictEqual(rowsOf('work.jira', '', 'invoices_test.go'), [], 'a file name');
  assert.deepStrictEqual(rowsOf('work.jira', '', 'api/upload.go:42'), [], 'a path');
  assert.deepStrictEqual(rowsOf('work.jira', '', 'https://github.com/acme/api/pull/12'), [], 'a PR\'s link');
  assert.deepStrictEqual(asked, ['PROJ-4568', 'PROJ-4569']);
});

test('Jira: a failure asking again may mend rejects with Try Again; Jira off on the server or a refused query says so in a row', async () => {
  JIRA.flaky = { status: 502, body: 'twg timed out' };
  await assert.rejects(rowsOf('work.jira', '#', 'flaky'), err => err.retry === true && err.title === 'Cannot search Jira: twg timed out');
  JIRA.off = { status: 503, body: 'jira is off' };
  assert.deepStrictEqual((await rowsOf('work.jira', '#', 'off')).map(r => [r.kind, r.title]), [['error', 'Jira is off here']]);
  JIRA['bad q'] = { status: 400, body: 'a query of words or a key' };
  assert.deepStrictEqual((await rowsOf('work.jira', '#', 'bad q')).map(r => [r.kind, r.title]), [['error', 'Cannot search Jira: a query of words or a key']]);
});

test('Ask the agent asks in the chat shown where the palette opened, ⌘Enter in a new chat of that scope; its actions pick another; and a question about the code fills Ask a Question', async () => {
  const rows = rowsOf('work.ask', '?', ' why is the export slow ');
  assert.deepStrictEqual(rows.map(r => [r.id, r.title, r.subtitle, r.effect || 'read']), [['ask:agent', 'Ask the agent: “why is the export slow”', 'here: the Board', 'read'],
    ['ask:code', 'Ask a question about the code: “why is the export slow”…', 'Ask a Question: an agent reads the code and answers, changing nothing', 'dialog']]);
  await rows[0].run(BOARD);
  rows[0].alt.run(BOARD);
  rows[0].alt.run(EDITOR);
  rows[0].alt.run(TODAY);
  rows[1].run(BOARD);
  assert.deepStrictEqual(calls, [['agent.ask', 'why is the export slow'], ['agent.newChat', { scope: 'board', ask: 'why is the export slow' }], ['agent.newChat', { scope: SPACE, ask: 'why is the export slow' }],
    ['agent.newChat', { scope: 'today', ask: 'why is the export slow' }], ['askSpace.ask', { question: 'why is the export slow' }]]);
  assert.strictEqual(rowsOf('work.ask', '?', 'why', EDITOR)[0].subtitle, 'here: PROJ-123\'s workspace');
  calls.length = 0;
  const acts = rows[0].actions(TODAY);
  assert.deepStrictEqual(acts.map(r => r.title), ['Ask in the Chat Shown: Today', 'Ask in a New Chat', 'Ask in the Board', 'Ask a Question about the Code…']);
  await byTitle(acts, 'Ask in the Board').run(TODAY);
  assert.deepStrictEqual(calls, [['ws.showDashboard'], ['dash.setView', 'board'], ['agent.ask', 'why is the export slow']]);
  assert.deepStrictEqual(rowsOf('work.ask', '?', '   '), []);
});

test('the Board\'s commands: Refresh writes, says what it does and is the Board\'s; Clean Up, New Ticket Session and Ask a Question ask first', () => {
  const refresh = pal.row('board.refresh', BOARD);
  assert.deepStrictEqual([refresh.effect, refresh.writes, refresh.subtitle, refresh.context, refresh.recent], ['write', ['ledger', 'Jira'], 'Pull the Jira issues of To Do, then PR state', 150, null]);
  for (const id of ['board.refresh', 'board.cleanup', 'board.new', 'board.ask', 'agent.newChat', 'devenv.release']) command(id).run(BOARD);
  assert.deepStrictEqual(calls, [['dash.refreshNow'], ['dash.cleanup'], ['dash.newTicketSession', ''], ['askSpace.ask'], ['agent.newChat', undefined], ['queue.release', 'PROJ-123']]);
  assert.strictEqual(pal.row('devenv.release', BOARD).title, 'Release the dev Lock…');
  P.set(OFF);
  assert.ok(!command('board.cleanup').when(BOARD) && !command('devenv.release').when(BOARD) && !command('board.jiraIssue').when(BOARD), 'no ticket tool, dev env or Jira');
});

test('the chips: a state\'s and a stage\'s of the profile, checked while pressed, each pressing its chip on the Board; Show Every Card while one narrows it', () => {
  let rows = rowsOf('work.chips', '>', '');
  assert.deepStrictEqual(rows.map(r => r.title), ['Filter the Board: Waiting for You', 'Filter the Board: At Your Turn', 'Filter the Board: Working', ...ON.stages.map(s => 'Filter the Board: ' + s.name)]);
  rows[1].run();
  byId(rows, 'chip:stage:' + ON.stages[0].id).run();
  assert.deepStrictEqual(calls, [['ws.showDashboard'], ['dash.setView', 'board'], ['dash.filter', 'turn'], ['ws.showDashboard'], ['dash.setView', 'board'], ['dash.stage', ON.stages[0].id]]);
  filters = { states: ['turn'], stage: '', query: '' };
  rows = rowsOf('work.chips', '>', '', EDITOR);
  assert.deepStrictEqual([rows[1].checked, rows[1].subtitle, rows[0].checked, rows[1].context, rows[rows.length - 1].title], [true, 'On now: again lets the chip go', false, 0, 'Show Every Card']);
  assert.strictEqual(rowsOf('work.chips', '>', '', BOARD)[0].context, 150, 'lifted over the Board');
});

test('the empty state: This ticket in its workspace, and Waiting for you, Enter attaching as its card does, never the place it opened in', () => {
  const secs = provider('work.tickets').empty(EDITOR);
  assert.deepStrictEqual(secs.map(s => s.title), ['This ticket · PROJ-123 · Implementing', 'Waiting for you']);
  assert.deepStrictEqual(secs[0].rows.map(r => r.title), ['Ticket', 'Plan', 'Move PROJ-123 to', 'PROJ-123\'s PRs', 'Ask the Agent about PROJ-123…']);
  assert.deepStrictEqual(secs[1].rows, [], 'PROJ-123 is where it opened');
  const over = provider('work.tickets').empty(BOARD);
  assert.deepStrictEqual(over.map(s => [s.name, s.rows.map(r => [r.id, r.subtitle])]), [['Waiting for you', [['wait:PROJ-123', 'your turn · claude-PROJ-123 · 4m']]]]);
  over[0].rows[0].run();
  assert.deepStrictEqual(calls, [['dash.attachSession', 'claude-PROJ-123']]);
  assert.deepStrictEqual(over[0].rows[0].recent, { kind: 'ticket', ref: 'PROJ-123', id: 't:PROJ-123' });
});

test('Waiting for you: Enter attaches the very session that waits, as its card\'s Attach does; one outside Workbench\'s tmux shows its workspace and says where it runs, resuming nothing', () => {
  const t = (key, sessions) => ticket(key, 'A ticket', 'implementing', { space: { exists: true, path: '/home/you/code/spaces/' + key }, local: { space: true, worktrees: [], branches: [] }, sessions });
  data = { ...DATA, tickets: [
    t('PROJ-125', [{ id: 'a', agent: 'claude', state: 'idle', detail: 'your turn', since: ago(10), host: { app: 'Terminal' } },
      { id: 'b', agent: 'claude', state: 'exited', resume: true, since: ago(60), tmux: { session: 'claude-PROJ-125', dead: true, kind: 'claude', role: 'ticket', ticket: 'PROJ-125' } }]),
    t('PROJ-127', [{ id: 'c', agent: 'claude', state: 'working', since: ago(1), tmux: { session: 'claude-PROJ-127', kind: 'claude', role: 'ticket', ticket: 'PROJ-127' } },
      { id: 'd', agent: 'claude', state: 'idle', detail: 'your turn', since: ago(6), tmux: { session: 'claude-PROJ-127-2', kind: 'claude', ticket: 'PROJ-127' } }]),
  ] };
  const [w] = provider('work.tickets').empty(BOARD).filter(s => s.name === 'Waiting for you');
  const by = id => w.rows.find(r => r.id === id);
  assert.deepStrictEqual(w.rows.map(r => [r.id, r.verb, r.subtitle]), [['wait:PROJ-125', 'Open Workspace', 'your turn · in Terminal · 10m'], ['wait:PROJ-127', 'Attach', 'your turn · claude-PROJ-127-2 · 6m']]);
  by('wait:PROJ-127').run();
  by('wait:PROJ-125').run();
  assert.deepStrictEqual(calls.filter(c => c[0] !== 'toast'), [['dash.attachSession', 'claude-PROJ-127-2'], ['ws.open', '/home/you/code/spaces/PROJ-125', { activate: true }]], 'the session at its turn, not the ticket\'s own working one; the dead pane never resumed');
  assert.match(named('toast')[0][1], /^PROJ-125's session waits in Terminal, which Workbench cannot attach to/);
});

test('the recents come back as rows: a ticket while the Board has it, an issue as picked, nothing known before the first poll', () => {
  const recall = e => provider('work.tickets').recall(e, BOARD);
  assert.strictEqual(recall({ kind: 'ticket', ref: 'PROJ-123' }).id, 't:PROJ-123');
  assert.strictEqual(recall({ kind: 'ticket', ref: 'PROJ-999' }), null, 'gone from the Board: dropped');
  assert.deepStrictEqual(Object.entries(recall({ kind: 'issue', ref: 'PROJ-300', title: 'PROJ-300  Two-factor reset', subtitle: 'In Progress' })).filter(([k]) => ['id', 'title', 'subtitle'].includes(k)),
    [['id', 'j:PROJ-300'], ['title', 'PROJ-300  Two-factor reset'], ['subtitle', 'In Progress']]);
  data = null;
  assert.strictEqual(recall({ kind: 'ticket', ref: 'PROJ-123' }), undefined);
});

test('the workspace\'s PR commands: Send PR Feedback and Ready for Review… beside a workspace with PRs, the drafts its choices', () => {
  assert.ok(command('prs.send').when(EDITOR) && !command('prs.send').when(BOARD));
  const drafts = pal.row('prs.ready', EDITOR).choices(EDITOR);
  assert.deepStrictEqual(drafts.map(r => [r.title, r.effect, r.subtitle]), [['api#12…', 'dialog', 'A draft']]);
  drafts[0].run();
  assert.deepStrictEqual(calls, [['rp.show', 'prs', 'api'], ['prs.ready', PR]]);
  P.set(OFF);
  assert.ok(!command('prs.ready').when(EDITOR), 'GitHub off');
});
