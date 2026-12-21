// Tests for web/dashutil.js's sandboxMark: a ticket's own sandbox, as its Board card's flag and its drawer
// row read it. Run with: node --test test/
process.env.TZ = 'America/New_York'; // the flag's clock times; before any Date
const test = require('node:test');
const assert = require('node:assert');
const { sandboxMark } = require('../web/dashutil.js');

const NOW = Date.parse('2026-10-20T21:00:00Z'); // 17:00 in New York
const hours = h => new Date(NOW + h * 3600000).toISOString().replace('.000', '');
const ticket = sandbox => ({ key: 'PROJ-1', sandbox });

test('sandboxMark: none without a sandbox or its id', () => {
  assert.strictEqual(sandboxMark(null, NOW), null);
  assert.strictEqual(sandboxMark({ key: 'PROJ-1' }, NOW), null);
  assert.strictEqual(sandboxMark(ticket({ state: 'created' }), NOW), null);
});

test('sandboxMark: up, with its builds, label and console', () => {
  const m = sandboxMark(ticket({ id: 'e1', state: 'created', expires: hours(72), label: 'full', url: 'https://e1-web.example.test',
    deployed: [{ app: 'api', commit: 'aaa1234567890 + uncommitted' }, { app: 'web', commit: '' }] }), NOW);
  assert.deepStrictEqual(m, { tone: 'ok', text: 'e1', head: 'e1 (full): up, expires in 3d (Oct 23 17:00)', runs: 'Runs api aaa1234 + uncommitted, web',
    tip: 'Sandbox e1 (full): up, expires in 3d (Oct 23 17:00)\nRuns api aaa1234 + uncommitted, web\nhttps://e1-web.example.test' }, 'the commit at the length every view shows it');
});

test('sandboxMark: being made, no builds yet', () => {
  const m = sandboxMark(ticket({ id: 'e2', state: 'creating', expires: hours(48), deployed: [] }), NOW);
  assert.strictEqual(m.tone, '');
  assert.strictEqual(m.tip, 'Sandbox e2: being made, expires in 2d (Oct 22 17:00)\nRuns none of its builds yet');
});

test('sandboxMark: warns within a day of expiring, and on a state it does not know', () => {
  assert.strictEqual(sandboxMark(ticket({ id: 'e3', state: 'created', expires: hours(5) }), NOW).tone, 'warn');
  assert.match(sandboxMark(ticket({ id: 'e3', state: 'created', expires: hours(5) }), NOW).tip, /expires in 5h \(22:00\)/);
  const odd = sandboxMark(ticket({ id: 'e4', state: 'stopping' }), NOW);
  assert.strictEqual(odd.tone, 'warn');
  assert.match(odd.tip, /^Sandbox e4: stopping\n/);
  assert.match(sandboxMark(ticket({ id: 'e4' }), NOW).tip, /: state unknown\n/);
});

test('sandboxMark: bad once it failed, is gone or ran out', () => {
  assert.strictEqual(sandboxMark(ticket({ id: 'e5', state: 'error', expires: hours(48) }), NOW).tone, 'bad');
  assert.match(sandboxMark(ticket({ id: 'e6', state: 'gone' }), NOW).tip, /gone \(expired or deleted\)/);
  const out = sandboxMark(ticket({ id: 'e7', state: 'created', expires: hours(-2) }), NOW);
  assert.strictEqual(out.tone, 'bad');
  assert.match(out.tip, /^Sandbox e7: up, ran out 2h ago\n/);
});
