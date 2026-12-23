// Tests for web/remoteutil.js, the words of the status bar's Remote Control item.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const u = require('../web/remoteutil.js');

const NOW = 1_800_000_000;

test('the item hides while Remote Control is off or unread', () => {
  for (const st of [null, undefined, { enabled: false }]) assert.strictEqual(u.view(st, NOW).hidden, true);
  assert.deepStrictEqual(u.headLines({ enabled: false }, NOW), []);
});

test('a running server reads Remote, with its sessions when it runs some', () => {
  assert.deepStrictEqual(u.view({ enabled: true, running: true, dir: '/w', sessions: 0 }, NOW),
    { hidden: false, label: 'Remote', tone: 'ok', title: 'Remote Control is running in /w' });
  const v = u.view({ enabled: true, running: true, dir: '/w', sessions: 2 }, NOW);
  assert.strictEqual(v.label, 'Remote · 2');
  assert.strictEqual(v.title, 'Remote Control is running in /w with 2 sessions');
});

test('a server waiting to start again says when; one failing says why', () => {
  const wait = u.view({ enabled: true, running: false, lastExit: '1', nextStart: NOW + 40 }, NOW);
  assert.strictEqual(wait.tone, 'busy');
  assert.strictEqual(wait.title, 'Remote Control exited (1); it starts again in 40s');
  const err = u.view({ enabled: true, running: false, lastError: 'remote_control.dir /x is not a folder' }, NOW);
  assert.deepStrictEqual([err.tone, err.title], ['err', 'Remote Control is not running: remote_control.dir /x is not a folder']);
  assert.strictEqual(u.view({ enabled: true, running: false }, NOW).title, 'Remote Control is starting');
});

test('the menu heads with the state, its starts and its last exit', () => {
  const lines = u.headLines({ enabled: true, running: true, dir: '/w', sessions: 1, startedAt: NOW - 60, starts: 2, lastExit: '0' }, NOW);
  assert.strictEqual(lines.length, 3);
  assert.strictEqual(lines[0], 'Remote Control is running in /w with 1 session');
  assert.match(lines[1], /^Since .+ · 2 starts by this Workbench$/);
  assert.strictEqual(lines[2], 'Last exit: 0');
});

test('the menu says the permission mode the server runs in and where it comes from', () => {
  const st = (permissionMode, modeSource) => ({ enabled: true, running: true, dir: '/w', sessions: 0, permissionMode, modeSource });
  assert.strictEqual(u.modeLine(st('plan', 'settings')), 'Permission mode: plan · from Settings › Agent permissions');
  assert.strictEqual(u.modeLine(st('default', 'args')), 'Permission mode: default · set by remote_control.args in the config');
  assert.strictEqual(u.modeLine(st('auto', 'default')), 'Permission mode: auto · Workbench\'s default, as Settings › Agent permissions has none');
  assert.strictEqual(u.modeLine(st('', '')), '', 'an older server says none');
  assert.deepStrictEqual(u.headLines(st('plan', 'settings'), NOW), ['Remote Control is running in /w', 'Permission mode: plan · from Settings › Agent permissions']);
});

test('a restart is a hold whose second line warns of the sessions it ends', () => {
  assert.deepStrictEqual(u.restartWords({ sessions: 3 }),
    { text: 'Restarting Remote Control', done: 'Remote Control restarted', failed: 'Not restarted', undone: 'Remote Control keeps running', also: 'It ends the 3 sessions running through it, here and on claude.ai/code.' });
  assert.strictEqual(u.restartWords({ sessions: 0 }).also, 'claude.ai/code and the Claude app lose it until it is back.');
});

test('the status bar has the item, and the page loads its scripts after the terminals', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'web', 'index.html'), 'utf8');
  assert.match(html, /<button id="sbRemote" class="sb-remote hidden"><\/button>/);
  const at = name => html.indexOf(`src="${name}"`);
  assert.ok(at('terminal.js') > 0 && at('remoteutil.js') > at('terminal.js') && at('remote.js') > at('remoteutil.js'));
});

test('a change of mode waiting for the remote session in use says so under the mode', () => {
  const st = { enabled: true, running: true, dir: '/w', sessions: 1, permissionMode: 'auto', modeSource: 'settings', pendingMode: 'plan' };
  assert.strictEqual(u.pendingLine(st), 'Restarts with plan when the remote session ends');
  assert.deepStrictEqual(u.headLines(st, NOW).slice(1, 3), ['Permission mode: auto · from Settings › Agent permissions', 'Restarts with plan when the remote session ends']);
  assert.strictEqual(u.pendingLine({ ...st, pendingMode: '' }), '', 'none waits: no line');
});
