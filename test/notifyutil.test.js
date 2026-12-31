// Tests for web/notifyutil.js, the pure part of CB.notify. Run with: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const n = require('../web/notifyutil.js');

const NOW = 100000;
const hold = (id, at, o = {}) => ({ id, kind: 'hold', state: 'held', at, until: at + 5000, can: { undo: true }, hold: { left: 5000, paused: false }, ...o });
const undo = (id, at, o = {}) => ({ id, kind: 'undo', state: 'done', at, until: at + 5000, can: { undo: true }, ...o });

test('every kind has one lifetime, and a failure none (it stays)', () => {
  assert.deepStrictEqual(n.LIFE, { hold: 5000, undo: 5000, result: 5000, end: 5000, say: 2500, fail: 0, said: 1500 });
  assert.strictEqual(n.BAR_MAX, 3);
  assert.strictEqual(n.PAUSE_CAP, 30000);
});

test('counting: a held hold, and an undo inside its until with its Undo', () => {
  for (const [name, r, want] of [
    ['held hold', hold('a', NOW), true],
    ['hold gone out', hold('a', NOW, { state: 'running' }), false],
    ['hold undone', hold('a', NOW, { state: 'undone' }), false],
    ['paused hold (until 0)', hold('a', NOW, { until: 0, hold: { left: 3000, paused: true } }), true],
    ['undo inside', undo('u', NOW - 1000), true],
    ['undo past its until', undo('u', NOW - 6000), false],
    ['undo without can.undo', undo('u', NOW, { can: {} }), false],
    ['undo taken back', undo('u', NOW, { state: 'undone' }), false],
    ['result', { id: 'r', kind: 'result', state: 'done', at: NOW }, false],
    ['nothing', null, false],
  ]) assert.strictEqual(n.counting(r, NOW), want, name);
});

test('ring: the part left and the second, from until - now, or hold.left while paused', () => {
  for (const [name, r, now, want] of [
    ['full', hold('a', NOW), NOW, { left: 1, secs: 5, paused: false }],
    ['2.5 s in', hold('a', NOW), NOW + 2500, { left: 0.5, secs: 3, paused: false }],
    ['past 0', hold('a', NOW), NOW + 6000, { left: 0, secs: 0, paused: false }],
    ['paused at 3.2 s', hold('a', NOW, { until: 0, hold: { left: 3200, paused: true } }), NOW + 20000, { left: 0.64, secs: 4, paused: true }],
    ['undo 4 s left', undo('u', NOW - 1000), NOW, { left: 0.8, secs: 4, paused: false }],
  ]) assert.deepStrictEqual(n.ring(r, now), want, name);
});

test('bar: the newest three, oldest first, then how many more; nothing while the bell is open', () => {
  const records = [hold('d', NOW), hold('c', NOW), hold('b', NOW - 10), undo('a', NOW - 20)]; // newest first, as CB.activity.all()
  const ids = o => o.shown.map(x => x.id);
  assert.deepStrictEqual([ids(n.bar({ records, now: NOW })), n.bar({ records, now: NOW }).more], [['b', 'c', 'd'], 1]);
  const pills = [{ id: 'p1', kind: 'say', at: NOW + 1 }];
  assert.deepStrictEqual(ids(n.bar({ records, pills, now: NOW })), ['c', 'd', 'p1']);
  assert.deepStrictEqual(n.bar({ records, pills, now: NOW, bellOpen: true }), { shown: [], more: 0 });
  assert.deepStrictEqual(ids(n.bar({ records: [hold('x', NOW, { state: 'done' }), { id: 'r', kind: 'result', state: 'done', at: NOW }], now: NOW })), []);
});

test('newestUndoable: what ⌘Z takes back, the newest hold, undo or Undo of a view setting', () => {
  const f = () => {};
  for (const [name, args, want] of [
    ['newest of two holds', { records: [hold('b', NOW), hold('a', NOW - 50)], now: NOW }, 'b'],
    ['an undo past its until is not', { records: [undo('u', NOW - 6000), hold('a', NOW - 50)], now: NOW }, 'a'],
    ['a view setting newer', { records: [hold('a', NOW - 50)], pills: [{ id: 'p', kind: 'undo', undo: f, at: NOW, until: NOW + 5000 }], now: NOW }, 'p'],
    ['a say is not', { pills: [{ id: 's', kind: 'say', at: NOW, until: NOW + 2500 }], now: NOW }, null],
    ['nothing', {}, null],
  ]) { const x = n.newestUndoable(args); assert.strictEqual(x && x.id, want, name); }
});

test('pillFor: one pill for a record that ended unseen; none watched, auto, taken back, an ask or poured into a job', () => {
  const end = o => ({ id: 'e', kind: 'job', state: 'done', key: 'PROJ-1', text: 'Made its workspace', seen: false, ...o });
  for (const [name, r, want] of [
    ['job done', end({ go: { label: 'Open workspace' } }), { kind: 'end', id: 'end-e', text: 'Made its workspace', key: 'PROJ-1', action: 'Open workspace', go: '' }],
    ['stopped', end({ state: 'stopped' }), { kind: 'end', id: 'end-e', text: 'Made its workspace', key: 'PROJ-1', action: '', go: '' }],
    ['failed, can retry', end({ state: 'failed', text: 'Not cleaned', can: { retry: true } }), { kind: 'fail', id: 'end-e', text: 'Not cleaned', key: 'PROJ-1', action: 'Retry', go: '' }],
    ['failed, keeps its Open', end({ state: 'failed', text: 'Not written', go: { label: 'Open walkthrough', view: 'workspace' } }), { kind: 'fail', id: 'end-e', text: 'Not written', key: 'PROJ-1', action: '', go: 'Open walkthrough' }],
    ['restart', end({ kind: 'hold', state: 'failed', text: 'Not sent: Workbench restarted', can: { retry: true } }), { kind: 'fail', id: 'end-e', text: 'Not sent: Workbench restarted', key: 'PROJ-1', action: 'Send again', go: '' }],
    ['seen', end({ seen: true }), null],
    ['auto', end({ auto: true }), null],
    ['undone', end({ state: 'undone' }), null],
    ['an ask', end({ ask: 'k1' }), null],
    ['into a job', end({ kind: 'hold', hold: { into: 'j1' } }), null],
    ['keep false', end({ kind: 'hold', hold: { keep: false } }), null],
    ['running', end({ state: 'running' }), null],
  ]) {
    const p = n.pillFor(r);
    assert.deepStrictEqual(p && { kind: p.kind, id: p.id, text: p.text, key: p.key, action: p.action, ...(p.kind === 'fail' || p.kind === 'end' ? { go: (p.go && p.go.label) || '' } : {}) }, want, name);
  }
});

test('typing: ⌘Z stays with an editor, a field or a terminal', () => {
  const el = (tag, o = {}) => ({ tagName: tag, type: o.type, isContentEditable: !!o.ce, closest: sel => (o.in && sel.split(', ').includes(o.in) ? {} : null) });
  for (const [name, e, want] of [
    ['text input', el('INPUT', { type: 'text' }), true],
    ['search input', el('INPUT', { type: 'search' }), true],
    ['checkbox', el('INPUT', { type: 'checkbox' }), false],
    ['textarea', el('TEXTAREA'), true],
    ['select', el('SELECT'), true],
    ['contenteditable', el('DIV', { ce: true }), true],
    ['Monaco', el('DIV', { in: '.monaco-editor' }), true],
    ['xterm', el('DIV', { in: '.xterm' }), true],
    ['a button', el('BUTTON'), false],
    ['body', el('BODY'), false],
    ['none', null, false],
  ]) assert.strictEqual(n.typing(e), want, name);
});

test('spoken: read once, with the seconds and the key that undoes a timed one', () => {
  for (const [args, want] of [
    [{ kind: 'hold', key: 'PROJ-1', text: 'Sending round 2', secs: 5 }, 'PROJ-1: Sending round 2, in 5 seconds. Undo: Command Z'],
    [{ kind: 'undo', text: 'Archived', secs: 0, undoKey: 'Control Z' }, 'Archived. Undo: Control Z'],
    [{ kind: 'fail', key: 'PROJ-8', text: 'Not cleaned' }, 'PROJ-8: Not cleaned'],
    [{ kind: 'result', key: 'nt-proj14-tax-api', text: 'Split G1 off to nt-proj14-tax-api' }, 'Split G1 off to nt-proj14-tax-api'],
    [{ kind: 'say', text: 'Copied' }, 'Copied'],
  ]) assert.strictEqual(n.spoken(args), want);
});

test('keyLead: a pill leads with its key unless its words name it', () => {
  for (const [key, text, want] of [
    ['PROJ-1', 'Made its workspace', 'PROJ-1'],
    ['nt-proj14-tax-api', 'Split G1 off to nt-proj14-tax-api', ''],
    ['PROJ-12', 'Archived PROJ-12', ''],
    ['PROJ-1', 'Archived PROJ-12', 'PROJ-1'],
    ['PROJ-1', "PROJ-1's agent was not asked", ''],
    ['a.b', 'Made axb', 'a.b'],
    ['', 'Copied', ''],
    ['PROJ-1', null, 'PROJ-1'],
  ]) assert.strictEqual(n.keyLead(key, text), want, `${key} / ${text}`);
});

test('failed: the words toast() is handed that say something did not work', () => {
  for (const [text, want] of [
    ['Cannot open x: path must be absolute', true], ['Could not copy the path', true], ["Couldn't reach it", true], ['Failed to fetch', true],
    ['Error: 500', true], ['Clean up failed: busy', true], ['Copied the path', false], ['Not yet', false], ['', false], [null, false],
  ]) assert.strictEqual(n.failed(text), want, String(text));
});

test('pauseLeft: 30 s of pause in all', () => {
  assert.deepStrictEqual([0, 12000, 30000, 45000].map(n.pauseLeft), [30000, 18000, 0, 0]);
});

test('noteOnly: a failure that can neither run again nor go anywhere, the failures the bell does not pin (bellutil.pinned turned round)', () => {
  const b = require('../web/bellutil.js');
  const cases = [
    [{ state: 'failed', kind: 'fail', can: {} }, true],
    [{ state: 'failed', kind: 'fail', can: {}, go: null }, true],
    [{ state: 'failed', kind: 'fail', can: {}, go: { label: '', view: '' } }, true],
    [{ state: 'failed', kind: 'fail', can: { retry: true } }, false],
    [{ state: 'failed', kind: 'fail', can: {}, go: { label: 'Show on Board', view: 'board' } }, false],
    [{ state: 'failed', kind: 'fail', can: {}, go: { view: 'board' } }, false],
    [{ state: 'failed', kind: 'hold', can: { retry: true } }, false],
    [{ state: 'done', kind: 'result', can: {} }, false],
  ];
  assert.deepStrictEqual(cases.map(([r]) => n.noteOnly(r)), cases.map(([, want]) => want));
  assert.deepStrictEqual(cases.filter(([r]) => r.state === 'failed').map(([r]) => n.noteOnly(r)), cases.filter(([r]) => r.state === 'failed').map(([r]) => !b.pinned(r)));
});
