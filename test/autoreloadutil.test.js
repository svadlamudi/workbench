// Tests for web/autoreloadutil.js: the build a page booted with, the one it is told, and when a page
// left open across a deploy is quiet enough to reload itself.
const test = require('node:test');
const assert = require('node:assert');
const u = require('../web/autoreloadutil.js');

test('bootOf: the wb-build entry of the page load\'s Server-Timing, else nothing', () => {
  for (const [name, nav, want] of [
    ['told', { serverTiming: [{ name: 'db', description: 'x' }, { name: 'wb-build', description: 'b1' }] }, 'b1'],
    ['other entries only', { serverTiming: [{ name: 'db', description: 'x' }] }, ''],
    ['no serverTiming', {}, ''],
    ['no navigation entry', null, ''],
    ['an empty description', { serverTiming: [{ name: 'wb-build', description: '' }] }, ''],
  ]) assert.strictEqual(u.bootOf(nav), want, name);
});

test('seen: the first id is the boot when the load told none; another is the target; the boot clears it', () => {
  for (const [name, st, id, want] of [
    ['first, no boot', { boot: '', target: '' }, 'b1', { boot: 'b1', target: '' }],
    ['the boot again', { boot: 'b1', target: '' }, 'b1', { boot: 'b1', target: '' }],
    ['a new build', { boot: 'b1', target: '' }, 'b2', { boot: 'b1', target: 'b2' }],
    ['a newer one', { boot: 'b1', target: 'b2' }, 'b3', { boot: 'b1', target: 'b3' }],
    ['rolled back to the boot', { boot: 'b1', target: 'b2' }, 'b1', { boot: 'b1', target: '' }],
    ['no id told', { boot: 'b1', target: 'b2' }, null, { boot: 'b1', target: 'b2' }],
  ]) assert.deepStrictEqual(u.seen(st, id), want, name);
});

test('blockers: what keeps a page from reloading, in order; [] once it is quiet', () => {
  const quiet = { dialog: false, held: false, field: false, unsent: false, unsaved: false, sinceInput: 2000 };
  for (const [name, over, want] of [
    ['quiet', {}, []],
    ['a dialog or menu', { dialog: true }, ['dialog']],
    ['a pointer held', { held: true }, ['held']],
    ['a field focused', { field: true }, ['field']],
    ['text not sent', { unsent: true }, ['unsent']],
    ['edits without their draft', { unsaved: true }, ['unsaved']],
    ['input just now', { sinceInput: 1999 }, ['input']],
    ['input never read', { sinceInput: undefined }, ['input']],
    ['all at once', { dialog: true, held: true, field: true, unsent: true, unsaved: true, sinceInput: 0 }, ['dialog', 'held', 'field', 'unsent', 'unsaved', 'input']],
  ]) assert.deepStrictEqual(u.blockers({ ...quiet, ...over }), want, name);
  assert.strictEqual(u.QUIET_MS, 2000);
  for (const k of ['dialog', 'held', 'field', 'unsent', 'unsaved', 'input']) assert.ok(u.BLOCKS[k], k);
});

test('reload: stale, quiet and not tried for that build already', () => {
  for (const [name, st, why, tried, want] of [
    ['stale and quiet', { boot: 'b1', target: 'b2' }, [], '', true],
    ['stale, busy', { boot: 'b1', target: 'b2' }, ['dialog'], '', false],
    ['current', { boot: 'b1', target: '' }, [], '', false],
    ['tried for it already', { boot: 'b1', target: 'b2' }, [], 'b2', false],
    ['tried for an older one', { boot: 'b1', target: 'b3' }, [], 'b2', true],
  ]) assert.strictEqual(u.reload(st, why, tried), want, name);
});

test('selectorOf: an element found again after a reload, by its id, a known class or its stable data in its scope', () => {
  for (const [name, el, want] of [
    ['an id', { tag: 'DIV', id: 'tree', cls: ['tree'], data: { p: 'x' }, scope: 'sidebar' }, '#tree'],
    ['the Agent composer', { tag: 'TEXTAREA', cls: ['ag-input'], data: {}, scope: 'rpAgent' }, '.ag-input'],
    ['a rail avatar, its path in its scope, its state left out', { tag: 'SPAN', cls: ['av'], data: { path: '/ws/PROJ-12', st: 'you', cur: 'true' }, scope: 'wsnav' }, '#wsnav span[data-path="/ws/PROJ-12"]'],
    ['two stable attributes, in order', { tag: 'BUTTON', cls: [], data: { rail: 'job', id: 'j1' }, scope: '' }, 'button[data-rail="job"][data-id="j1"]'],
    ['a camel-cased one', { tag: 'BUTTON', cls: [], data: { tab: 'board' }, scope: 'homeTabs' }, '#homeTabs button[data-tab="board"]'],
    ['quotes and backslashes in a value', { tag: 'SPAN', cls: [], data: { path: 'a"b\\c' }, scope: '' }, 'span[data-path="a\\"b\\\\c"]'],
    ['an empty stable attribute', { tag: 'SPAN', cls: [], data: { path: '' }, scope: 'wsnav' }, ''],
    ['nothing stable', { tag: 'DIV', cls: ['native-edit-context'], data: { st: 'x' }, scope: 'app' }, ''],
  ]) assert.strictEqual(u.selectorOf(el), want, name);
  assert.ok(u.RESTORE_MS > u.SETTLE_MS && u.FOCUS);
});
