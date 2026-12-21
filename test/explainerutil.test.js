// Tests for web/explainerutil.js, the explainer's flows: a ```flow block read from JSON or YAML, the
// SVG swimlanes it draws (a node and an edge each), its legend's kinds and its views. Run with:
// node --test test/
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const u = require('../web/explainerutil.js');

const fixtureFlow = () => /```flow\n([\s\S]*?)\n```/.exec(fs.readFileSync(path.join(__dirname, 'fixtures', 'plan-proj-12.md'), 'utf8'))[1];
const count = (svg, cls) => (svg.match(new RegExp(`class="${cls}"`, 'g')) || []).length;

test('a YAML flow reads into lanes, nodes, edges and views', () => {
  const r = u.parseFlow(fixtureFlow());
  assert.ok(r.ok, r.error);
  assert.deepStrictEqual(r.flow.lanes.map(l => l.label), ['Customer', 'Identity provider', 'acme · api + web']);
  assert.strictEqual(r.flow.nodes.length, 8);
  assert.deepStrictEqual(r.flow.nodes.find(n => n.id === 'list'), { id: 'list', lane: 'acme', label: 'Client list', sub: 'admin ✓ · non-admin ?', kind: 'unresolved', row: 2 });
  assert.deepStrictEqual(r.flow.edges.map(e => e.kind), ['current', 'current', 'proposal', 'proposal', 'verified']);
  assert.deepStrictEqual(r.flow.views.map(v => [v.id, v.nodes.length, v.default]), [['today', 3, false], ['approve', 5, true], ['fail', 4, false]]);
});

test('a JSON flow reads the same; edges to unknown nodes are dropped, a node takes the next row of its lane', () => {
  const r = u.parseFlow(JSON.stringify({ lanes: ['api', 'web'], nodes: [{ id: 'a', lane: 'api' }, { id: 'b', lane: 'api', kind: 'bogus' }, { id: 'c', lane: 'web' }],
    edges: [{ from: 'a', to: 'c' }, { from: 'a', to: 'zz' }] }));
  assert.ok(r.ok);
  assert.deepStrictEqual(r.flow.nodes.map(n => [n.id, n.lane, n.row, n.kind]), [['a', 'api', 0, 'verified'], ['b', 'api', 1, 'verified'], ['c', 'web', 0, 'verified']]);
  assert.strictEqual(r.flow.edges.length, 1);
});

test('a flow that does not read says why', () => {
  assert.strictEqual(u.parseFlow('{ nope').ok, false);
  assert.strictEqual(u.parseFlow('just words').ok, false);
  assert.match(u.flowHTML('{ nope'), /This flow does not read/);
});

test('the SVG draws a lane, node and edge each, the unresolved with a ?', () => {
  const svg = u.flowSVG(u.parseFlow(fixtureFlow()).flow);
  assert.strictEqual(count(svg, 'fx-lane'), 3);
  assert.strictEqual(count(svg, 'fx-node'), 8);
  assert.strictEqual(count(svg, 'fx-edge'), 5);
  assert.strictEqual(count(svg, 'fx-q'), 1);
  assert.match(svg, /data-kind="current"/);
  assert.match(svg, /data-kind="proposal"/);
});

test('a view dims what it leaves out; the default view is the one marked', () => {
  const f = u.parseFlow(fixtureFlow()).flow;
  assert.strictEqual(u.viewOf(f).id, 'approve');
  assert.strictEqual(u.viewOf(f, 'today').id, 'today');
  const today = u.flowSVG(f, { view: 'today' });
  assert.strictEqual((today.match(/class="fx-node"[^>]*data-dim/g) || []).length, 5);
  assert.match(u.chipsHTML(f, 'fail'), /data-fx-view="fail" aria-pressed="true"/);
  assert.strictEqual(u.chipsHTML({ views: [] }), '');
});

test('the legend lists the kinds a flow uses, in order', () => {
  const f = u.parseFlow(fixtureFlow()).flow;
  assert.deepStrictEqual(u.legendOf(f).map(l => l.kind), ['current', 'proposal', 'unresolved', 'verified']);
  assert.strictEqual(u.legendOf(u.parseFlow('{"nodes":[{"id":"a","kind":"current"}]}').flow)[0].text, "dashed red = today's failure");
});

test('label text is escaped', () => {
  const svg = u.flowSVG(u.parseFlow('{"nodes":[{"id":"a","label":"<b>x</b>"}]}').flow);
  assert.ok(!svg.includes('<b>x'));
  assert.match(svg, /&lt;b&gt;x/);
});
