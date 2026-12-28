// Tests for first launch's pure part: web/setuputil.js (steps, defaults, found rows, summary and the
// finish body). Run with: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const u = require('../web/setuputil.js');

const PROFILE = { features: { devEnv: true, jira: true }, devEnv: { name: 'dev' }, jira: { startStatus: 'In Progress', reviewStatus: 'In Review', mergedStatus: 'Ready to Ship' } };
const NO_ENV = { features: {}, jira: {} };
const found = (detail = '') => ({ found: true, detail });
const STATE = {
  probe: { git: found('2.47.0'), gh: found('alex'), claude: found('signed in'), codex: { found: false }, twg: { found: false }, ticket: { found: false } },
  clones: { path: '/home/alex/code', repos: 14 }, spaces: { path: '/home/alex/code/spaces', plugin: true }, jira: { connected: false }, ticketDefaults: {},
};

test('five steps; the state of each against the current one', () => {
  assert.deepStrictEqual(u.STEPS.map(s => s.name), ['Connect', 'How it works', 'Agents', 'Look & keys', 'Ready']);
  assert.deepStrictEqual([0, 1, 2, 3, 4].map(i => u.stepState(i, 2)), ['done', 'done', 'cur', 'todo', 'todo']);
});

test('the defaults a skip keeps, and the picks over what the server holds', () => {
  assert.deepStrictEqual({ ...u.DEFAULTS }, { agent: 'claude', plan: 'high', qaEnv: 'sandbox', permission: 'auto', passes: 9, notify: true, theme: 'material-darker', density: 'comfortable', textSize: 13, keymap: 'jetbrains' });
  assert.strictEqual(u.picksOf({ ticketDefaults: { plan: 'max', max_passes: 3 } }).plan, 'max');
  assert.strictEqual(u.picksOf({ ticketDefaults: { plan: 'auto' } }).plan, 'high', 'Auto is a per-start choice, not a default');
  assert.strictEqual(u.picksOf({ ticketDefaults: { max_passes: 3 } }, { passes: 6 }).passes, 6);
  assert.strictEqual(u.skipLine(u.DEFAULTS), 'Claude Code · Rail + Tree · JetBrains keys');
});

test('the found rows mark what is there, optional or missing', () => {
  const rows = Object.fromEntries(u.connectRows(STATE).map(r => [r.id, r]));
  assert.deepStrictEqual(Object.keys(rows), ['git', 'gh', 'claude', 'codex', 'ticket', 'jira']);
  assert.deepStrictEqual([rows.git.mark, rows.git.detail], ['ok', 'git 2.47.0']);
  assert.strictEqual(rows.gh.detail, 'GitHub CLI (gh) signed in · alex');
  assert.strictEqual(rows.claude.detail, 'signed in · does the work in each workspace');
  assert.deepStrictEqual([rows.codex.mark, rows.ticket.mark, rows.jira.mark, rows.jira.action], ['optional', 'optional', 'optional', 'Connect Jira…']);
  const connected = Object.fromEntries(u.connectRows({ ...STATE, jira: { connected: true, site: 'acme.atlassian.net' } }).map(r => [r.id, r]));
  assert.deepStrictEqual([connected.jira.mark, connected.jira.action, connected.jira.detail], ['ok', '', 'connected · acme.atlassian.net']);
  assert.strictEqual(u.connectRows({ probe: { failed: 'timed out' } })[0].id, 'probe');
  // what is there says so in its fix's place (w127b); the plugin row never had a fix
  assert.deepStrictEqual(Object.fromEntries(Object.values(connected).map(r => [r.id, r.done])), { git: 'Installed', gh: 'Signed in', claude: 'Installed', codex: '', ticket: '', jira: 'Connected' });
  const folders = u.folderRows(STATE);
  assert.deepStrictEqual(folders.map(f => [f.path, f.plugin]), [['~/code', false], ['~/code/spaces', true]]);
  assert.match(folders[0].detail, /^14 repos found/);
});

test('the glossary names the shared dev env only when the profile has one, and the pass limit picked', () => {
  const words = p => u.glossary(p, 6).map(r => r[0]);
  assert.deepStrictEqual(words(PROFILE), ['Workspace', 'Agent', 'Pass', 'Round', 'QA run', 'Sandbox · dev']);
  assert.deepStrictEqual(words(NO_ENV).slice(-1), ['Sandbox']);
  assert.match(u.glossary(PROFILE, 6)[2][1], /up to 6 times/);
  assert.deepStrictEqual(u.qaChoices(PROFILE).map(c => c[0]), ['sandbox', 'dev']);
  assert.deepStrictEqual(u.qaChoices(NO_ENV).map(c => c[0]), ['sandbox']);
  assert.match(u.reachText(PROFILE), /In Progress on Start, In Review on Ready for review, Ready to Ship on the last merge/);
  assert.match(u.reachText(NO_ENV), /Jira moves on Start/);
});

test('the summary words the picks; finishBody and prefsOf carry them', () => {
  const picks = { ...u.DEFAULTS, plan: 'light', permission: 'default', passes: 6, density: 'compact', textSize: 14 };
  const s = Object.fromEntries(u.summary(picks, STATE, PROFILE).map(r => [r.id, r]));
  assert.strictEqual(s.agent.detail, 'Claude Code · planning Low · QA in its own sandbox · permissions Ask every time · 6 passes');
  assert.strictEqual(s.theme.detail, 'Material Darker · Compact · 14 · JetBrains keys');
  assert.deepStrictEqual([s.jira.mark, s.jira.detail], ['optional', 'skipped · connect from Settings, or start without a ticket']);
  assert.match(u.summary({ ...picks, qaEnv: 'dev' }, STATE, PROFILE)[0].detail, /QA on the shared dev/);
  assert.deepStrictEqual(u.finishBody(picks), {
    ticket_defaults: { agent: 'claude', plan: 'light', qa_env: 'sandbox', permission_mode: 'default', max_passes: 6 },
    ui: { 'ui.density': 'compact', 'ui.textSize': 14, 'notify.desktop': true, theme: 'material-darker' },
  });
  assert.deepStrictEqual(u.prefsOf(picks), { 'ui.density': 'compact', 'ui.textSize': 14, 'notify.desktop': true });
});

test('new asks are those not seen before', () => {
  assert.deepStrictEqual(u.newAsks(['a', 'b'], [{ id: 'a' }, { id: 'c' }, null]).map(a => a.id), ['c']);
  assert.deepStrictEqual(u.newAsks(null, [{ id: 'a' }]).map(a => a.id), ['a']);
});


test('a missing tool carries the one command that fixes it, for the platform (G-11)', () => {
  const missing = { probe: { git: { found: false }, gh: { found: false }, claude: { found: false }, codex: { found: false } } };
  const cmds = (state, mac) => Object.fromEntries(u.connectRows(state, { mac }).map(r => [r.id, r.cmd]));
  assert.deepStrictEqual(cmds(missing, true), { git: 'xcode-select --install', gh: 'brew install gh', claude: 'npm install -g @anthropic-ai/claude-code', codex: 'npm install -g @openai/codex', ticket: '', jira: '' });
  assert.deepStrictEqual([cmds(missing, false).git, cmds(missing, false).gh], ['sudo apt install git', 'sudo apt install gh']);
  assert.deepStrictEqual(cmds(STATE, true), { git: '', gh: '', claude: '', codex: 'npm install -g @openai/codex', ticket: '', jira: '' }, 'nothing to copy for what is there');
  assert.strictEqual(cmds({ probe: { gh: found('') } }, true).gh, 'gh auth login', 'found but signed out: the sign-in');
  for (const r of u.connectRows(missing)) assert.ok(!(r.cmd && r.action), r.id + ' has one fix');
});

test('a long folder keeps its start and its last folders around one … (G-13)', () => {
  assert.strictEqual(u.midPath('~/code'), '~/code');
  const long = '~/.local/state/workbench-redesign/qa/b6help/world/home/code/spaces';
  const mid = u.midPath(long, 40);
  assert.ok(mid.length <= 40, mid);
  assert.match(mid, /^~\/\.local\/.*…\/.*code\/spaces$/);
  assert.strictEqual(u.folderRows(STATE)[0].full, '/home/alex/code', 'the whole path for the tooltip');
  assert.ok(u.midPath('/' + 'x'.repeat(80), 30).length <= 30);
});

test('first launch offers the text sizes Settings does (D46)', () => {
  const themes = require('../web/theme.js');
  const range = [];
  for (let n = themes.TEXT_MIN; n <= themes.TEXT_MAX; n++) range.push(n);
  assert.deepStrictEqual(u.TEXT_SIZES, range);
});

test('Run setup again starts from what the browser keeps, not the defaults', () => {
  const kept = { 'ui.density': 'compact', 'ui.textSize': 15, 'notify.desktop': false };
  const got = u.savedPicks(k => kept[k], 'new-ui-dark');
  assert.deepStrictEqual(got, { theme: 'new-ui-dark', density: 'compact', textSize: 15, notify: false });
  assert.deepStrictEqual(u.picksOf({ ticketDefaults: { max_passes: 6 } }, got), { ...u.DEFAULTS, passes: 6, theme: 'new-ui-dark', density: 'compact', textSize: 15, notify: false }, 'the server\'s ticket defaults as saved too');
  assert.deepStrictEqual(u.savedPicks(() => undefined, ''), {}, 'nothing kept: the defaults stand');
  assert.deepStrictEqual(u.savedPicks(k => ({ 'ui.density': 'roomy', 'ui.textSize': 'big' }[k]), 'material-darker'), { theme: 'material-darker' }, 'a value the wizard has no choice for is left out');
});
